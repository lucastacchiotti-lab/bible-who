const socket = io();
const app = document.getElementById('app');
const KEY = 'bibleWho';
let session = JSON.parse(localStorage.getItem(KEY) || 'null'); // { code, playerId }
let state = null;
let viewKey = null; // fase + numero turno dell'ultima schermata completa

const CLUE_ROWS = 5;
const SWIPE_MIN = 10; // px di scorrimento: anche un po' basta, al rilascio l'indizio si scopre tutto
const COLORS = ['#13817a', '#e4572e', '#7b4fb8', '#2a4d7a', '#b8861b', '#2f5d3a', '#c2185b', '#4a6fa5', '#8b3a2b', '#3d7a3d'];
const ALIGN = {
  positive: { label: 'Personaggio positivo', color: '#5d7a3a' },
  negative: { label: 'Personaggio negativo', color: '#b84a24' },
  comparsa: { label: 'Comparsa biblica', color: '#2f5f8a' },
};
const LEVELS = [
  ['misto', 'Mista (tutti i livelli)'],
  ['facile', 'Facile'],
  ['medio', 'Medio'],
  ['difficile', 'Difficile'],
];
const levelLabel = (v) => LEVELS.find(([k]) => k === v)?.[1] ?? v;
const levelOptions = (selected) => LEVELS.map(([v, l]) => `<option value="${v}" ${v === selected ? 'selected' : ''}>${l}</option>`).join('');
const CONFETTI_COLORS = ['#e0a526', '#b84a24', '#5d7a3a', '#2f5f8a', '#f4e6c8'];

let swipe = null; // scorrimento in corso sul velo: { y0, dy, max }
let renderAfterSwipe = false; // stato ricevuto durante lo scorrimento: aggiorna alla fine
let busy = false; // azione inviata, in attesa del nuovo stato

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initial = (name) => esc(String(name || '?').trim().charAt(0).toUpperCase());
const avatar = (p, i) => `<span class="av" style="--c:${COLORS[i % COLORS.length]}">${initial(p.name)}</span>`;

function saveSession(data) {
  session = data;
  localStorage.setItem(KEY, JSON.stringify(data));
}

function clearSession() {
  session = null;
  state = null;
  localStorage.removeItem(KEY);
  render();
}

function send(event, data = {}) {
  socket.emit(event, data, (res) => {
    if (res && !res.ok) alert(res.error);
  });
}

function nameOf(id) {
  return state?.players.find((p) => p.id === id)?.name ?? '?';
}

// Creazione stanza: solo dopo il PIN organizzatore (tenuto in memoria, mai salvato)
let showCreate = false;
let createPin = null;

function createRoom() {
  const name = document.getElementById('name').value;
  const numPlayers = Number(document.getElementById('numPlayers').value);
  const turnsPerPlayer = Number(document.getElementById('turnsPerPlayer').value);
  const level = document.getElementById('level').value;
  socket.emit('create', { name, numPlayers, turnsPerPlayer, level, pin: createPin }, (res) => {
    if (!res.ok) {
      if (/PIN/.test(res.error)) createPin = null; // PIN errato: si richiede di nuovo
      alert(res.error);
      return render();
    }
    showCreate = false;
    createPin = null;
    saveSession({ code: res.code, playerId: res.playerId });
  });
}

function joinRoom() {
  const name = document.getElementById('joinName').value;
  const code = document.getElementById('code').value;
  socket.emit('join', { code, name }, (res) => {
    if (!res.ok) return alert(res.error);
    saveSession({ code: res.code, playerId: res.playerId });
  });
}

// Rientro automatico: se la stanza non esiste più (riavvio del server), si pulisce la sessione senza avvisi
socket.on('connect', () => {
  if (!session) return render();
  socket.emit('join', { code: session.code, playerId: session.playerId }, (res) => {
    if (!res.ok) clearSession();
  });
});

socket.on('state', (s) => {
  state = s;
  busy = false; // lo stato nuovo arriva dopo l'azione: si può scorrere di nuovo
  if (swipe) {
    renderAfterSwipe = true; // non toccare il DOM mentre il dito è sul velo
    return;
  }
  patchTurnOrRender();
});

// Titolo: BIBLE e WHO? con la stessa larghezza, misurata e scalata via JS
function title(small = false) {
  return `<h1 class="title ${small ? 'small' : ''}"><span class="t-line t-bible">BIBLE</span><span class="t-line t-who">WHO?</span></h1>`;
}

function fitTitle() {
  document.querySelectorAll('.title').forEach((el) => {
    const width = el.clientWidth;
    const lines = el.querySelectorAll('.t-line');
    if (!width || !lines.length) return;
    lines.forEach((line) => {
      line.style.fontSize = '100px';
      const w = line.getBoundingClientRect().width;
      if (w) line.style.fontSize = `${(100 * width) / w}px`;
    });
  });
}

function optionsHtml(from, to, selected) {
  let html = '';
  for (let i = from; i <= to; i++) html += `<option value="${i}" ${i === selected ? 'selected' : ''}>${i}</option>`;
  return html;
}

function home() {
  const join = `<section class="panel">
      <h3>Entra in una saletta</h3>
      <label class="field"><span>Il tuo nome</span><input id="joinName" type="text" maxlength="20" placeholder="Es. Charles T. Russel"></label>
      <label class="field"><span>Codice saletta</span><input id="code" class="code-input" type="text" maxlength="4" placeholder="ABCD" autocapitalize="characters"></label>
      <button class="gold" data-act="join">Entra</button>
    </section>`;
  let create;
  if (!showCreate) {
    create = `<button class="banner" data-act="openCreate"><span class="bn-ico">+</span><span><b>Crea una saletta</b><small>Riservato all'organizzatore</small></span></button>`;
  } else if (!createPin) {
    create = `<section class="panel">
        <h3>PIN organizzatore</h3>
        <label class="field"><span>PIN</span><input id="pin" type="password" inputmode="numeric" maxlength="12" placeholder="••••••••"></label>
        <div class="actions"><button class="ghost" data-act="closeCreate">Annulla</button><button class="gold" data-act="pin">Continua</button></div>
      </section>`;
  } else {
    create = `<section class="panel">
        <h3>Crea una saletta</h3>
        <label class="field"><span>Il tuo nome</span><input id="name" type="text" maxlength="20" placeholder="Es. Charles T. Russel"></label>
        <div class="row2">
          <label class="field"><span>Giocatori</span><select id="numPlayers">${optionsHtml(2, 10, 4)}</select></label>
          <label class="field"><span>Turni a testa</span><select id="turnsPerPlayer">${optionsHtml(1, 10, 2)}</select></label>
        </div>
        <label class="field"><span>Schede</span><select id="level">${levelOptions('misto')}</select></label>
        <div class="actions"><button class="ghost" data-act="closeCreate">Annulla</button><button class="gold" data-act="create">Crea saletta</button></div>
      </section>`;
  }
  const cards = `<button class="banner" data-act="schede"><span class="bn-ico">≡</span><span><b>Schede personaggi</b><small>Riservato all'organizzatore</small></span></button>`;
  return `${title()}${join}${create}${cards}`;
}

function lobby() {
  const cfg = state.config;
  const seats = state.players.map((p, i) => `
    <div class="seat ${p.online ? '' : 'offline'}">${avatar(p, i)}<span class="nm">${esc(p.name)}</span>${p.id === state.you ? '<span class="tag">tu</span>' : ''}</div>`).join('');
  const free = Math.max(0, cfg.numPlayers - state.players.length);
  const empty = Array.from({ length: free }, () => '<div class="seat empty">posto libero</div>').join('');
  const ready = state.players.length === cfg.numPlayers;
  const controls = state.isHost
    ? `<section class="panel">
         <h3>Impostazioni</h3>
         <div class="row2">
           <div class="field"><span>Giocatori</span>
             <div class="stepper"><button data-step="cfgPlayers" data-d="-1">−</button><b id="cfgPlayers" data-min="${Math.max(2, state.players.length)}" data-max="10">${cfg.numPlayers}</b><button data-step="cfgPlayers" data-d="1">+</button></div></div>
           <div class="field"><span>Turni a testa</span>
             <div class="stepper"><button data-step="cfgTurns" data-d="-1">−</button><b id="cfgTurns" data-min="1" data-max="10">${cfg.turnsPerPlayer}</b><button data-step="cfgTurns" data-d="1">+</button></div></div>
         </div>
         <label class="field"><span>Schede</span><select id="cfgLevel">${levelOptions(cfg.level)}</select></label>
         <div class="actions">
           <button class="ghost" data-act="configure">Salva</button>
           <button class="gold" data-act="start" ${ready ? '' : 'disabled'}>Inizia partita</button>
         </div>
         <p class="hint-line">${ready ? 'Tutti pronti: si può partire.' : `Servono ${cfg.numPlayers} giocatori per iniziare.`}</p>
       </section>`
    : `<section class="panel"><p class="muted">In attesa che l'host avvii la partita: ${cfg.numPlayers} giocatori, ${cfg.turnsPerPlayer} turni a testa, schede: ${esc(levelLabel(cfg.level))}.</p></section>`;
  return `<section class="lobby-hero"><div class="kicker">Sala d'attesa</div></section>${title()}
    <section class="code-tile">
      <div class="label">Codice saletta</div>
      <div class="code">${esc(state.code)}</div>
      <div class="sub">Condividilo con gli amici</div>
      <button class="copy-btn ghost" data-act="copy">Copia codice</button>
    </section>
    <h4 class="sec-h">Giocatori ${state.players.length}/${cfg.numPlayers}</h4>
    <div class="seats">${seats}${empty}</div>
    ${controls}
    <p class="leave"><button class="small danger" data-act="leave">Esci dalla saletta</button></p>`;
}

// Barra in alto: titolo e pulsante Punti (la classifica si apre e si chiude toccando altrove)
function brandHtml() {
  return '<span class="brand"><span class="b-bible">BIBLE</span><b class="b-who">WHO?</b></span>';
}

function header() {
  const t = state.turn;
  const label = state.phase === 'turn' ? `Turno ${t.number}/${t.total}` : 'Rivelato';
  return `<header class="top">
      <span class="turnmini">${label}</span>
      ${brandHtml()}
      <button class="icon-btn" data-act="scores" aria-label="Classifica"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4zM7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 0 1-3 3"/></svg></button>
    </header>
    <div class="scores-panel" id="scores">${scoresList()}</div>`;
}

function scoresList() {
  const sorted = [...state.players].sort((a, b) => b.score - a.score);
  const rows = sorted.map((p, i) => `<li class="${p.id === state.you ? 'me' : ''}">
      ${avatar(p, state.players.indexOf(p))}<span class="nm">${esc(p.name)}${p.id === state.you ? ' <em>(tu)</em>' : ''}</span><b>${p.score}</b></li>`).join('');
  return `<h4>Classifica</h4><ol class="board">${rows}</ol>`;
}

// Risposta del giocatore: pulsante sopra il velo, poi la conferma in basso nel blocco
// Slot sotto la barra: la risposta data sostituisce il pulsante Rispondi; il passo lascia il pulsante Rispondi
function answerBar() {
  const t = state.turn;
  const mine = state.guesses[0];
  if (mine) return `<div class="my-answer">Hai risposto: <b>${esc(mine.text)}</b> <span>indizio ${mine.clueIndex}</span></div>`;
  if (t.clueIndex < 1) return '<button class="ghost" disabled>Aspetta il primo indizio</button>';
  if (state.isNarrator) return '<button class="gold" data-act="openSheet">Rispondi</button>';
  if (t.passedIds.includes(state.you)) return '<div class="my-answer passed">Hai passato · aspetti gli altri</div>';
  return '<div class="ans-btns"><button class="gold" data-act="openSheet">Rispondi</button><button class="ghost" data-act="pass">Passo</button></div>';
}

// Il narratore può scorrere solo quando tutti hanno risposto o passato (dal primo indizio in poi)
function canSwipeNow() {
  return Boolean(state.isNarrator && state.phase === 'turn' && (state.turn.clueIndex < 1 || state.turn.waitingIds.length === 0));
}

function sheet() {
  return `<div class="sheet" data-act="closeSheet"><div class="sheet-inner">
      <h3>La tua risposta</h3>
      <input id="guessText" type="text" maxlength="60" placeholder="Chi è?" autocomplete="off">
      <div class="sheet-btns">
        <button class="ghost" data-act="closeSheet">Indietro</button>
        <button class="gold" data-act="guess">Invia</button>
      </div>
    </div></div>`;
}

// Telefono: righe degli indizi, coperte dal velo. Il narratore vede il testo sotto il velo, gli altri no.
function phone() {
  const card = state.card;
  const a = ALIGN[card.alignment] || ALIGN.positive;
  const shown = card.clues.length;
  const named = Boolean(state.character);
  const canSwipe = canSwipeNow();
  const rows = Array.from({ length: CLUE_ROWS }, (_, i) => rowHtml(i, card, shown)).join('');
  const nameRow = `<li class="row name" data-row="${CLUE_ROWS}"><span class="num">?</span><span class="txt">${named ? esc(state.character) : ''}</span></li>`;
  const head = `<div class="screen-head"><span class="cat">${a.label}</span><span class="count">${shown}/${CLUE_ROWS}</span></div>`;
  const info = coverInfo(canSwipe, shown);
  return `<div class="phone">
      <div class="screen ${canSwipe ? 'swipeable' : ''}" style="--accent:${a.color}" data-cover="${shown}">
        ${head}
        <ol class="rows">${rows}${nameRow}</ol>
        <div class="cover ${info.done ? 'compact' : ''} ${info.swipe ? 'swipe' : ''}" id="cover">
          <span class="grip"></span>
          <span class="hint">${info.hint}</span>
          <span class="sub">${info.sub}</span>
          <span class="chev"><i></i><i></i><i></i></span>
        </div>
      </div>
    </div>`;
}

// Testo del velo: a 5/5 diventa un RIVELA compatto con frecce
function coverInfo(canSwipe, shown) {
  const done = shown >= CLUE_ROWS;
  const waiting = (state.turn?.waitingIds ?? []).map(nameOf).join(', ');
  let hint;
  const sub = ''; // nessuna didascalia sotto lo scorrimento: resta solo il testo in grassetto
  if (state.isNarrator) {
    hint = canSwipe ? (done ? 'RIVELA' : `Scorri per scoprire l'indizio ${shown + 1}`) : `In attesa di: ${waiting}`;
  } else {
    hint = done ? 'Il narratore sta per rivelare' : `Il narratore sta per scoprire l'indizio ${shown + 1}`;
  }
  return { hint, sub, done, swipe: canSwipe };
}

function rowHtml(i, card, shown) {
  const open = i < shown;
  const under = !open && card.allClues ? card.allClues[i] : null; // solo narratore: testo sotto il velo
  const text = open ? card.clues[i] : under ?? '';
  return `<li class="row ${open ? 'open' : ''}" data-row="${i}"><span class="num">${i + 1}</span><span class="txt">${esc(text)}</span></li>`;
}

function turnView(revealingNow) {
  return `<div class="app-turn">${header()}
    <div class="answer-slot" id="answerSlot">${revealingNow ? '' : answerBar()}</div>
    <div class="stage">${phone()}</div>
    ${sheet()}
  </div>`;
}

// Dopo il personaggio: risposte di tutti, conferme del narratore, pulsante prossimo personaggio
function answersList() {
  if (!state.guesses.length) return '<p class="muted">Nessuna risposta in questo turno.</p>';
  return state.guesses.map((g) => {
    const pts = g.status === 'ok' ? 6 - g.clueIndex : 0;
    const verdict = state.isNarrator
      ? `<div class="verdict-btns"><button class="ok-btn ${g.status === 'ok' ? 'on' : ''}" data-act="decide" data-id="${g.id}" data-yes="1">✔</button><button class="no-btn ${g.status === 'no' ? 'on' : ''}" data-act="decide" data-id="${g.id}" data-yes="0">✘</button></div>`
      : `<span class="badge ${g.status}">${g.status === 'ok' ? '✔ CORRETTA' : g.status === 'no' ? '✘ ERRATA' : 'IN ATTESA'}</span>`;
    return `<div class="ans ${g.status}">
      <div class="who"><b>${esc(g.name)}</b><span class="txt">«${esc(g.text)}»</span><small>indizio ${g.clueIndex} · ${pts} pt</small></div>
      ${verdict}</div>`;
  }).join('');
}

function approvingView() {
  const enter = enterNext;
  enterNext = false;
  const pending = state.guesses.some((g) => g.status === 'pending');
  const a = ALIGN[state.card.alignment] || ALIGN.positive;
  const foot = state.isNarrator
    ? `<button class="gold big" data-act="close" ${pending ? 'disabled' : ''}>Prossimo personaggio</button>
       ${pending ? '<p class="hint-line">Decidi tutte le risposte per continuare.</p>' : ''}`
    : '<p class="wait">In attesa del narratore…</p>';
  const card = `<span class="cat">${a.label}</span><h2 class="who">${esc(state.character)}</h2>`;
  return `<div class="app-turn approving">${header()}
    <div class="ans-wrap ${enter ? 'enter' : ''}">
      <section class="reveal" style="--accent:${a.color}">${card}</section>
      <section class="answers"><h3>Risposte</h3>${answersList()}</section>
      <footer class="foot">${foot}</footer>
    </div>
  </div>`;
}

function ended() {
  const sorted = [...state.players].sort((a, b) => b.score - a.score);
  // Podio dall'ultimo al primo: il vincitore entra per ultimo
  const n = sorted.length;
  const list = sorted.map((p, i) => `<div class="place" style="--d:${((n - 1 - i) * 0.35).toFixed(2)}s"><span class="pos">${i + 1}</span><span>${esc(p.name)}</span><span class="pts">${p.score}</span></div>`).join('');
  return `<div class="ended-page">${title()}<section class="panel"><h3>Partita finita</h3><div class="podium">${list}</div></section>
    <button class="gold" data-act="leave">Torna all'inizio</button></div>`;
}

// Rivelazione: l'ultimo scorrimento mostra la parola nello slot, poi la schermata sale e compaiono le risposte
let lastPhase = null;
let revealing = false; // sequenza di rivelazione in corso
let enterNext = false; // la prossima schermata "approving" sale dal basso

function revealStage() {
  revealing = true;
  lastPhase = 'reveal'; // altrimenti render() rilancia la rivelazione in loop
  app.innerHTML = turnView(true); // slot risposta vuoto durante la rivelazione
  finishRender(); // velo sulla riga della parola
  const screen = document.querySelector('.screen');
  const cover = document.getElementById('cover');
  setTimeout(() => { if (cover && screen) cover.style.top = `${screen.clientHeight}px`; }, 400); // il velo scende: la parola resta
  setTimeout(() => {
    revealing = false;
    enterNext = true;
    render();
  }, 1800);
}

function render() {
  app.classList.toggle('game-mode', Boolean(session && state && (state.phase === 'turn' || state.phase === 'approving')));
  document.documentElement.classList.toggle('in-game', app.classList.contains('game-mode'));
  if (!session) {
    viewKey = null;
    app.innerHTML = home();
    return finishRender();
  }
  if (!state) return (app.innerHTML = '<p class="loading">Connessione in corso…</p>');
  if (revealing) return; // la sequenza termina da sola
  if (state.phase === 'approving' && lastPhase === 'turn') return revealStage();
  const views = {
    lobby: lobby,
    turn: () => turnView(false),
    approving: approvingView,
    ended: ended,
  };
  app.innerHTML = views[state.phase]();
  viewKey = `${state.phase}:${state.turn?.number ?? 0}`;
  lastPhase = state.phase;
  finishRender();
  celebrate();
}

// Coriandoli una sola volta per partita, solo sull'interfaccia del vincitore
let confettiFor = null;
function celebrate() {
  if (state.phase !== 'ended' || confettiFor === state.code) return;
  const top = Math.max(...state.players.map((p) => p.score));
  if (!state.players.some((p) => p.id === state.you && p.score === top)) return;
  confettiFor = state.code;
  const box = document.createElement('div');
  box.className = 'confetti';
  box.innerHTML = Array.from({ length: 120 }, (_, i) => `<i style="left:${Math.random() * 100}%;background:${CONFETTI_COLORS[i % CONFETTI_COLORS.length]};animation-delay:${(Math.random() * 1.2).toFixed(2)}s;animation-duration:${(2.6 + Math.random() * 2).toFixed(2)}s;--sway:${Math.round((Math.random() * 2 - 1) * 80)}px"></i>`).join('');
  document.body.appendChild(box);
  setTimeout(() => box.remove(), 6000);
}

// Logo della barra: le due righe vanno dal bordo superiore a quello inferiore della barra
// e hanno la stessa larghezza (la più stretta viene allargata con letter-spacing)
function fitBrand() {
  document.querySelectorAll('.top').forEach((top) => {
    const brand = top.querySelector('.brand');
    if (!brand) return;
    const cs = getComputedStyle(top);
    const h = top.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    if (h <= 0) return;
    const bible = brand.querySelector('.b-bible');
    const who = brand.querySelector('.b-who');
    brand.style.height = `${h}px`;
    bible.style.fontSize = who.style.fontSize = `${h / 1.59}px`; // 1.59: maiuscole (0,73) più interlinea (0,86)
    bible.style.letterSpacing = who.style.letterSpacing = '0px';
    const wb = bible.getBoundingClientRect().width;
    const ww = who.getBoundingClientRect().width;
    if (wb < ww) bible.style.letterSpacing = `${(ww - wb) / 5}px`;
    else who.style.letterSpacing = `${(wb - ww) / 4}px`;
  });
}

// Righe a pixel interi: i bordi del velo cadono esattamente sui divisori
function layoutRows() {
  const ol = document.querySelector('.screen ol.rows');
  if (!ol) return;
  const lis = ol.querySelectorAll('li.row');
  const total = ol.clientHeight;
  const each = Math.floor(total / lis.length);
  lis.forEach((li, i) => {
    li.style.height = `${i === lis.length - 1 ? total - each * (lis.length - 1) : each}px`;
  });
}

function finishRender() {
  fitTitle();
  fitBrand();
  layoutRows();
  const cover = document.getElementById('cover');
  if (cover) {
    cover.style.transition = 'none'; // posizione iniziale senza animazione
    placeCover(restCoverTop());
    void cover.offsetHeight;
    cover.style.transition = '';
  }
  bindCover();
}

// Aggiornamento senza ricostruire lo schermo: il velo e il campo risposta restano attivi
function patchTurnOrRender() {
  const screen = document.querySelector('.screen');
  if (state.phase !== 'turn' || viewKey !== `turn:${state.turn.number}` || !screen || !state.card) return render();
  app.classList.add('game-mode');
  const card = state.card;
  const shown = card.clues.length;
  const canSwipe = canSwipeNow();
  screen.querySelectorAll('li.row').forEach((li, i) => {
    if (i >= CLUE_ROWS) return;
    const wasOpen = li.classList.contains('open');
    const open = i < shown;
    const under = !open && card.allClues ? card.allClues[i] : null;
    const txt = li.querySelector('.txt');
    const text = open ? card.clues[i] : under ?? '';
    if (txt.textContent !== text) txt.textContent = text;
    li.classList.toggle('open', open);
    if (open && !wasOpen) {
      li.classList.add('fresh');
      setTimeout(() => li.classList.remove('fresh'), 600);
    }
  });
  const nameTxt = screen.querySelector('li.row.name .txt');
  if (state.character && nameTxt.textContent !== state.character) nameTxt.textContent = state.character;
  screen.dataset.cover = String(shown);
  screen.querySelector('.count').textContent = `${shown}/${CLUE_ROWS}`;
  const cover = document.getElementById('cover');
  const info = coverInfo(canSwipe, shown);
  cover.classList.toggle('compact', info.done);
  cover.classList.toggle('swipe', info.swipe);
  cover.querySelector('.hint').textContent = info.hint;
  cover.querySelector('.sub').textContent = info.sub;
  screen.classList.toggle('swipeable', canSwipe);
  document.querySelector('.turnmini').textContent = `Turno ${state.turn.number}/${state.turn.total}`;
  document.getElementById('scores').innerHTML = scoresList();
  const slot = document.getElementById('answerSlot');
  const bar = answerBar();
  if (slot.innerHTML !== bar) slot.innerHTML = bar;
  if (state.guesses.length) document.querySelector('.app-turn').classList.remove('sheet-open');
  placeCover(restCoverTop());
  bindCover();
}

// Velo: posizione di riposo = inizio della prima riga coperta (data-cover = righe già scoperte)
function screenEl() {
  return document.querySelector('.screen[data-cover]');
}

function rowAt(index) {
  return screenEl()?.querySelectorAll('li.row')[index] ?? null;
}

function restCoverTop() {
  const row = rowAt(Number(screenEl()?.dataset.cover));
  return row ? row.offsetTop : null;
}

function placeCover(top) {
  const cover = document.getElementById('cover');
  if (cover && top !== null) cover.style.top = `${top}px`;
}

function swipeStart(y) {
  if (!document.getElementById('cover') || busy || !canSwipeNow()) return;
  const row = rowAt(Number(screenEl().dataset.cover));
  swipe = { y0: y, dy: 0, max: row ? row.offsetHeight : 74 };
  document.getElementById('cover').classList.add('dragging');
}

function swipeMove(y) {
  if (!swipe) return;
  swipe.dy = Math.min(Math.max(0, y - swipe.y0), swipe.max);
  placeCover(restCoverTop() + swipe.dy);
}

function swipeEnd() {
  if (!swipe) return;
  const { dy } = swipe;
  swipe = null;
  document.getElementById('cover')?.classList.remove('dragging');
  if (dy >= SWIPE_MIN) return commitSwipe(); // scoperto tutto: niente ritorno indietro
  if (renderAfterSwipe) {
    renderAfterSwipe = false;
    return patchTurnOrRender();
  }
  placeCover(restCoverTop()); // scorrimento nullo: torna su, animato dal CSS
}

// Scorrimento completato: il velo va alla riga successiva e il server registra lo step
function commitSwipe() {
  if (busy || !state) return;
  busy = true;
  const next = rowAt(Number(screenEl()?.dataset.cover) + 1);
  if (next) placeCover(next.offsetTop);
  const done = (res) => {
    if (res && !res.ok) {
      busy = false;
      alert(res.error);
      patchTurnOrRender();
    }
  };
  if (state.turn.clueIndex < CLUE_ROWS) socket.emit('showClue', {}, done);
  else socket.emit('reveal', {}, done);
}

function bindCover() {
  const cover = document.querySelector('.screen #cover');
  if (!cover || cover.dataset.bound) return; // una sola volta per elemento: niente doppi listener
  cover.dataset.bound = '1';
  cover.addEventListener('touchstart', (e) => swipeStart(e.touches[0].clientY), { passive: true });
  cover.addEventListener('touchmove', (e) => {
    if (!swipe) return;
    e.preventDefault(); // niente scroll della pagina mentre si scorre il velo
    swipeMove(e.touches[0].clientY);
  }, { passive: false });
  cover.addEventListener('touchend', swipeEnd);
  cover.addEventListener('touchcancel', swipeEnd);
  cover.addEventListener('mousedown', (e) => swipeStart(e.clientY));
}

// Mouse (desktop): movimento e rilascio sul documento
document.addEventListener('mousemove', (e) => swipe && swipeMove(e.clientY));
document.addEventListener('mouseup', () => swipe && swipeEnd());

// Classifica: si chiude toccando un punto qualsiasi fuori dal pannello
document.addEventListener('pointerdown', (e) => {
  const open = document.querySelector('.app-turn.scores-open');
  if (open && !e.target.closest('#scores, [data-act="scores"]')) open.classList.remove('scores-open');
});

document.addEventListener('click', (e) => {
  const step = e.target.closest('[data-step]');
  if (step) {
    const b = document.getElementById(step.dataset.step);
    const v = Math.min(Number(b.dataset.max), Math.max(Number(b.dataset.min), Number(b.textContent) + Number(step.dataset.d)));
    b.textContent = v;
    return;
  }
  const el = e.target.closest('[data-act]');
  if (!el) return;
  switch (el.dataset.act) {
    case 'create': return createRoom();
    case 'openCreate': showCreate = true; return render();
    case 'schede': return window.open('/schede', '_blank', 'noopener');
    case 'closeCreate': showCreate = false; createPin = null; return render();
    case 'pin': {
      const v = document.getElementById('pin').value.trim();
      if (!v) return;
      createPin = v;
      return render();
    }
    case 'join': return joinRoom();
    case 'leave': return clearSession();
    case 'configure':
      return send('configure', {
        numPlayers: Number(document.getElementById('cfgPlayers').textContent),
        turnsPerPlayer: Number(document.getElementById('cfgTurns').textContent),
        level: document.getElementById('cfgLevel').value,
      });
    case 'start': return send('start');
    case 'copy':
      navigator.clipboard?.writeText(state.code).catch(() => {});
      el.textContent = 'Copiato ✓';
      setTimeout(() => { el.textContent = 'Copia codice'; }, 1500);
      return;
    case 'scores': return document.querySelector('.app-turn')?.classList.toggle('scores-open');
    case 'openSheet': {
      const app_ = document.querySelector('.app-turn');
      app_.classList.add('sheet-open');
      setTimeout(() => document.getElementById('guessText')?.focus(), 50);
      return;
    }
    case 'closeSheet':
      if (e.target !== el) return; // tocco dentro del foglio: non chiudere
      return document.querySelector('.app-turn')?.classList.remove('sheet-open');
    case 'pass': return send('pass');
    case 'guess': return sendGuess();
    case 'decide': return send('decide', { guessId: el.dataset.id, approved: el.dataset.yes === '1' });
    case 'close': {
      // Due tocchi: il primo arma il pulsante, il secondo passa al personaggio successivo
      if (!el.classList.contains('armed')) {
        el.classList.add('armed');
        el.textContent = 'Tocca di nuovo per confermare';
        setTimeout(() => {
          if (!el.isConnected) return;
          el.classList.remove('armed');
          el.textContent = 'Prossimo personaggio';
        }, 3000);
        return;
      }
      return send('closeTurn');
    }
  }
});

function sendGuess() {
  const input = document.getElementById('guessText');
  const text = input ? input.value.trim() : '';
  if (!text) return;
  socket.emit('guess', { text }, (res) => {
    if (res && !res.ok) return alert(res.error);
    input.value = '';
    document.querySelector('.app-turn')?.classList.remove('sheet-open');
  });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'guessText') sendGuess();
});

window.addEventListener('resize', () => {
  fitTitle();
  fitBrand();
  layoutRows();
  placeCover(restCoverTop());
});

render();
