const socket = io();
const app = document.getElementById('app');
const KEY = 'bibleWho';
let session = JSON.parse(localStorage.getItem(KEY) || 'null'); // { code, playerId }
let state = null;
let viewKey = null; // fase + numero turno dell'ultima schermata completa

const CLUE_ROWS = 5;
const SWIPE_THRESHOLD = 60; // px di scorrimento verso il basso per scoprire la riga successiva
const COLORS = ['#13817a', '#e4572e', '#7b4fb8', '#2a4d7a', '#b8861b', '#2f5d3a', '#c2185b', '#4a6fa5', '#8b3a2b', '#3d7a3d'];
const ALIGN = {
  positive: { label: 'Personaggio positivo', color: '#2f5d3a' },
  negative: { label: 'Personaggio negativo', color: '#8b3a2b' },
  comparsa: { label: 'Comparsa biblica', color: '#2a4d7a' },
};

let swipe = null; // scorrimento in corso sul velo: { y0, dy, max }
let renderAfterSwipe = false; // stato ricevuto durante lo scorrimento: aggiorna alla fine
let busy = false; // azione inviata, in attesa del nuovo stato

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const initial = (name) => esc(String(name || '?').trim().charAt(0).toUpperCase());
const colorOf = (i) => COLORS[i % COLORS.length];
const avatar = (p, i) => `<span class="av" style="--c:${colorOf(i)}">${initial(p.name)}</span>`;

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

function createRoom() {
  const name = document.getElementById('name').value;
  const numPlayers = Number(document.getElementById('numPlayers').value);
  const turnsPerPlayer = Number(document.getElementById('turnsPerPlayer').value);
  socket.emit('create', { name, numPlayers, turnsPerPlayer }, (res) => {
    if (!res.ok) return alert(res.error);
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

socket.on('connect', () => {
  if (!session) return render();
  socket.emit('join', { code: session.code, playerId: session.playerId }, (res) => {
    if (!res.ok) {
      alert(res.error);
      clearSession();
    }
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

function home() {
  return `${title()}
    <section class="panel">
      <h3>Crea una stanza</h3>
      <label class="field"><span>Il tuo nome</span><input id="name" type="text" maxlength="20" placeholder="Es. Anna"></label>
      <div class="row2">
        <label class="field"><span>Giocatori</span><select id="numPlayers">${optionsHtml(2, 10, 4)}</select></label>
        <label class="field"><span>Turni a testa</span><select id="turnsPerPlayer">${optionsHtml(1, 10, 2)}</select></label>
      </div>
      <button class="gold" data-act="create">Crea stanza</button>
    </section>
    <section class="panel">
      <h3>Entra in una stanza</h3>
      <label class="field"><span>Il tuo nome</span><input id="joinName" type="text" maxlength="20" placeholder="Es. Bruno"></label>
      <label class="field"><span>Codice stanza</span><input id="code" class="code-input" type="text" maxlength="4" placeholder="ABCD" autocapitalize="characters"></label>
      <button data-act="join">Entra</button>
    </section>`;
}

function optionsHtml(from, to, selected) {
  let html = '';
  for (let i = from; i <= to; i++) html += `<option value="${i}" ${i === selected ? 'selected' : ''}>${i}</option>`;
  return html;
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
             <div class="stepper"><button class="ghost" data-step="cfgPlayers" data-d="-1">−</button><b id="cfgPlayers" data-min="${Math.max(2, state.players.length)}" data-max="10">${cfg.numPlayers}</b><button class="ghost" data-step="cfgPlayers" data-d="1">+</button></div></div>
           <div class="field"><span>Turni a testa</span>
             <div class="stepper"><button class="ghost" data-step="cfgTurns" data-d="-1">−</button><b id="cfgTurns" data-min="1" data-max="10">${cfg.turnsPerPlayer}</b><button class="ghost" data-step="cfgTurns" data-d="1">+</button></div></div>
         </div>
         <div class="actions">
           <button class="ghost" data-act="configure">Salva impostazioni</button>
           <button class="gold" data-act="start" ${ready ? '' : 'disabled'}>Inizia partita</button>
         </div>
         <p class="hint-line">${ready ? 'Tutti pronti: si può partire.' : `Servono ${cfg.numPlayers} giocatori per iniziare.`}</p>
       </section>`
    : `<section class="panel"><p class="muted">In attesa che l'host avvii la partita: ${cfg.numPlayers} giocatori, ${cfg.turnsPerPlayer} turni a testa.</p></section>`;
  return `${title(true)}
    <section class="code-tile">
      <div class="label">Codice stanza</div>
      <div class="code">${esc(state.code)}</div>
      <p class="sub">Condividilo con gli altri giocatori</p>
    </section>
    <section class="panel" style="padding-top:14px"><div class="seats">${seats}${empty}</div></section>
    ${controls}
    <p style="text-align:center;margin-top:auto"><button class="small danger" data-act="leave">Esci</button></p>`;
}

// Barra in alto: punteggi sempre visibili, ✓ su chi ha già risposto
function topbar() {
  const t = state.turn;
  const chips = state.players.map((p, i) => {
    const answered = state.phase === 'turn' && state.guessedIds?.includes(p.id);
    return `<div class="chip ${p.id === state.you ? 'me' : ''} ${p.online ? '' : 'offline'}">
      ${avatar(p, i)}<span>${esc(p.name)}</span>
      ${p.id === t.narratorId ? '<span class="crown" title="Narratore">✦</span>' : ''}
      <b>${p.score}</b>${answered ? '<span class="tick" title="Risposta inviata">✓</span>' : ''}</div>`;
  }).join('');
  return `<div class="topbar">${chips}</div>
    <div class="turnline"><h2>Turno ${t.number} di ${t.total}</h2><p>Narratore: ${esc(nameOf(t.narratorId))}${state.isNarrator ? ' (tu)' : ''}</p></div>`;
}

// Parte bassa: risposta (se non ancora inviata) oppure, in approvazione, il riepilogo
function dockMode() {
  if (state.phase === 'approving') return 'approve';
  if (state.isNarrator) return 'none';
  if (state.turn.clueIndex < 1) return 'wait';
  if (state.guessedIds.includes(state.you)) return 'sent';
  return 'guess';
}

function dock() {
  const mode = dockMode();
  const body = {
    approve: approvalBlock,
    none: () => '',
    wait: () => '<p class="wait">Aspetta il primo indizio…</p>',
    sent: () => '', // risposta inviata: niente pannello, la spunta è in alto
    guess: () => `<div class="guess-row">
        <input id="guessText" type="text" maxlength="60" placeholder="Chi è?" autocomplete="off">
        <button class="gold" data-act="guess">Invia</button>
      </div>`,
  }[mode];
  return { mode, html: body() };
}

function approvalBlock() {
  const rows = state.guesses.map((g) => {
    const pts = g.status === 'ok' ? 6 - g.clueIndex : 0;
    const verdict = state.isNarrator
      ? `<div class="approve-box"><button class="gold" data-act="decide" data-id="${g.id}" data-yes="1" ${g.status === 'ok' ? 'disabled' : ''}>✔</button><button class="danger" data-act="decide" data-id="${g.id}" data-yes="0" ${g.status === 'no' ? 'disabled' : ''}>✘</button></div>`
      : (g.status === 'ok' ? '<span class="ok">Corretta</span>' : g.status === 'no' ? '<span class="no">Errata</span>' : '<span class="muted">In attesa</span>');
    return `<tr><td>${esc(g.name)}</td><td>${esc(g.text)}</td><td>${g.clueIndex}</td><td>${pts}</td><td>${verdict}</td></tr>`;
  }).join('');
  const pending = state.guesses.some((g) => g.status === 'pending');
  const table = state.guesses.length
    ? `<table><tr><th>Giocatore</th><th>Risposta</th><th>Indizio</th><th>Pt</th><th></th></tr>${rows}</table>`
    : '<p class="muted">Nessuna risposta.</p>';
  const close = state.isNarrator
    ? `<div style="margin-top:10px"><button class="gold" data-act="close" ${pending ? 'disabled' : ''}>Chiudi turno</button></div>`
    : '';
  return `<section class="panel"><h3>Risposte</h3>${table}${close}</section>`;
}

// Telefono: righe degli indizi, coperte dal velo. Il narratore vede il testo sotto il velo, gli altri no.
function phone() {
  const card = state.card;
  const a = ALIGN[card.alignment] || ALIGN.positive;
  const shown = card.clues.length;
  const named = Boolean(state.character);
  const canSwipe = state.isNarrator && state.phase === 'turn';
  const rows = Array.from({ length: CLUE_ROWS }, (_, i) => rowHtml(i, card, shown)).join('');
  const nameRow = `<li class="row name" data-row="${CLUE_ROWS}"><span class="num">?</span><span class="txt">${named ? esc(state.character) : ''}</span></li>`;
  const head = `<div class="screen-head"><span class="cat">${a.label}</span><span class="count">${state.phase === 'approving' ? 'Rivelato' : `${shown}/${CLUE_ROWS}`}</span></div>`;
  if (state.phase === 'approving') {
    return `<div class="phone"><div class="screen" style="--accent:${a.color}" data-cover="${CLUE_ROWS}">${head}<ol class="rows">${rows}${nameRow}</ol></div></div>`;
  }
  const hint = canSwipe
    ? (shown >= CLUE_ROWS ? 'Scorri giù per rivelare il personaggio' : `Scorri giù per scoprire l'indizio ${shown + 1}`)
    : (shown >= CLUE_ROWS ? 'Il narratore sta per rivelare il personaggio' : `Il narratore sta per scoprire l'indizio ${shown + 1}`);
  const sub = canSwipe ? 'Un gesto, un indizio' : 'Attendi il narratore';
  return `<div class="phone">
      <div class="screen ${canSwipe ? 'swipeable' : ''}" style="--accent:${a.color}" data-cover="${shown}">
        ${head}
        <ol class="rows">${rows}${nameRow}</ol>
        <div class="cover" id="cover">
          <span class="grip"></span>
          <span class="hint">${hint}</span>
          <span class="sub">${sub}</span>
          ${canSwipe ? '<span class="arrow">↓</span>' : ''}
        </div>
      </div>
      <div class="${canSwipe ? 'tab' : 'tab ghost'}">${canSwipe ? 'SCORRI' : 'IN ATTESA'}</div>
    </div>`;
}

function rowHtml(i, card, shown) {
  const open = i < shown;
  const under = !open && card.allClues ? card.allClues[i] : null; // solo narratore: testo sotto il velo
  const text = open ? card.clues[i] : under ?? '';
  return `<li class="row ${open ? 'open' : ''}" data-row="${i}"><span class="num">${i + 1}</span><span class="txt">${esc(text)}</span></li>`;
}

function turn() {
  const d = dock();
  return `<div class="game"><div id="head">${topbar()}</div><div class="stage">${phone()}</div><div class="dock" data-mode="${d.mode}">${d.html}</div></div>`;
}

function ended() {
  const sorted = [...state.players].sort((a, b) => b.score - a.score);
  const list = sorted.map((p, i) => `<div class="place"><span class="pos">${i + 1}</span><span>${esc(p.name)}</span><span class="pts">${p.score}</span></div>`).join('');
  return `${title()}<section class="panel"><h3>Partita finita</h3><div class="podium">${list}</div></section>
    <button class="gold" data-act="leave">Torna all'inizio</button>`;
}

function render() {
  if (!session) {
    viewKey = null;
    app.innerHTML = home();
    return finishRender();
  }
  if (!state) return (app.innerHTML = '<p class="loading">Connessione in corso…</p>');
  const views = { lobby, turn, approving: turn, ended };
  app.innerHTML = views[state.phase]();
  viewKey = `${state.phase}:${state.turn?.number ?? 0}`;
  finishRender();
}

function finishRender() {
  fitTitle();
  const cover = document.getElementById('cover');
  if (cover) {
    cover.style.transition = 'none'; // posizione iniziale senza animazione
    placeCover(restCoverTop());
    void cover.offsetHeight;
    cover.style.transition = '';
  }
  bindCover();
}

// Aggiornamento senza ricostruire lo schermo: il velo continua l'animazione
function patchTurn() {
  const screen = document.querySelector('.screen');
  if (!screen || !state.card) return render();
  const card = state.card;
  const shown = card.clues.length;
  const canSwipe = state.isNarrator && state.phase === 'turn';
  const rows = screen.querySelectorAll('li.row');
  rows.forEach((li, i) => {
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
  const nameLi = screen.querySelector('li.row.name .txt');
  if (state.character && nameLi.textContent !== state.character) nameLi.textContent = state.character;
  screen.dataset.cover = String(shown);
  screen.querySelector('.count').textContent = `${shown}/${CLUE_ROWS}`;
  const hintEl = screen.querySelector('.hint');
  if (hintEl && canSwipe) {
    hintEl.textContent = shown >= CLUE_ROWS ? 'Scorri giù per rivelare il personaggio' : `Scorri giù per scoprire l'indizio ${shown + 1}`;
  }
  document.getElementById('head').innerHTML = topbar();
  // il campo risposta si ricostruisce solo se cambia modalità: così non perde il testo digitato
  const dockEl = document.querySelector('.dock');
  const d = dock();
  if (dockEl.dataset.mode !== d.mode) {
    dockEl.dataset.mode = d.mode;
    dockEl.innerHTML = d.html;
  }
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
  if (!document.getElementById('cover') || busy) return;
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
  if (dy >= SWIPE_THRESHOLD) return commitSwipe();
  if (renderAfterSwipe) {
    renderAfterSwipe = false;
    return patchTurnOrRender();
  }
  placeCover(restCoverTop()); // torna su: animato dal CSS
}

function patchTurnOrRender() {
  if (state.phase === 'turn' && viewKey === `turn:${state.turn.number}`) return patchTurn();
  render();
}

// Scorrimento completato: anima il velo alla riga successiva e chiede al server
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
  const cover = document.querySelector('.screen.swipeable #cover');
  if (!cover) return;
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
    case 'join': return joinRoom();
    case 'leave': return clearSession();
    case 'configure':
      return send('configure', {
        numPlayers: Number(document.getElementById('cfgPlayers').textContent),
        turnsPerPlayer: Number(document.getElementById('cfgTurns').textContent),
      });
    case 'start': return send('start');
    case 'guess': return sendGuess();
    case 'decide': return send('decide', { guessId: el.dataset.id, approved: el.dataset.yes === '1' });
    case 'close': return send('closeTurn');
  }
});

function sendGuess() {
  const input = document.getElementById('guessText');
  const text = input ? input.value.trim() : '';
  if (!text) return;
  socket.emit('guess', { text }, (res) => {
    if (res && !res.ok) return alert(res.error);
    input.value = '';
  });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'guessText') sendGuess();
});

window.addEventListener('resize', fitTitle);

render();
