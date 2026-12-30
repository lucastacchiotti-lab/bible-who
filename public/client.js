const socket = io();
const app = document.getElementById('app');
const KEY = 'bibleWho';
let session = JSON.parse(localStorage.getItem(KEY) || 'null'); // { code, playerId }
let state = null;

const CLUE_ROWS = 5;
const SWIPE_THRESHOLD = 60; // px di scorrimento verso il basso per scoprire la riga successiva
let swipe = null; // scorrimento in corso sul velo: { y0, dy, max }
let renderAfterSwipe = false; // stato ricevuto durante lo scorrimento: ridisegna alla fine
let busy = false; // azione inviata, in attesa del nuovo stato

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const opts = (from, to, selected) => {
  let html = '';
  for (let i = from; i <= to; i++) html += `<option value="${i}" ${i === selected ? 'selected' : ''}>${i}</option>`;
  return html;
};
const initial = (name) => esc(String(name || '?').trim().charAt(0).toUpperCase());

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
    renderAfterSwipe = true; // non ricostruire il DOM mentre il dito è sul velo
    return;
  }
  render();
});

const title = () => `<h1 class="title"><span class="big">BIBLE</span><span class="small">WHO?</span></h1>`;

function home() {
  return `${title()}
    <section class="panel">
      <h3>Crea una stanza</h3>
      <label class="field"><span>Il tuo nome</span><input id="name" type="text" maxlength="20" placeholder="Es. Anna"></label>
      <div class="row2">
        <label class="field"><span>Giocatori</span><select id="numPlayers">${opts(2, 10, 4)}</select></label>
        <label class="field"><span>Turni a testa</span><select id="turnsPerPlayer">${opts(1, 10, 2)}</select></label>
      </div>
      <button data-act="create">Crea stanza</button>
    </section>
    <section class="panel">
      <h3>Entra in una stanza</h3>
      <label class="field"><span>Il tuo nome</span><input id="joinName" type="text" maxlength="20" placeholder="Es. Bruno"></label>
      <label class="field"><span>Codice stanza</span><input id="code" class="code-input" type="text" maxlength="4" placeholder="ABCD" autocapitalize="characters"></label>
      <button class="ghost" data-act="join">Entra</button>
    </section>`;
}

function scores() {
  const list = state.players
    .map((p) => {
      const tags = [];
      if (state.turn && p.id === state.turn.narratorId) tags.push('narratore');
      if (state.guessedIds?.includes(p.id) && state.phase === 'turn') tags.push('ha risposto');
      if (!p.online) tags.push('offline');
      return `<li class="${p.id === state.you ? 'me' : ''}">
        <span class="avatar">${initial(p.name)}</span>
        <span class="name">${esc(p.name)} <span class="tag">${tags.join(' · ')}</span></span>
        <span class="pts">${p.score}</span></li>`;
    })
    .join('');
  return `<section class="panel"><h3>Punteggi</h3><ul class="scores">${list}</ul></section>`;
}

function seats() {
  const taken = state.players.map((p) => {
    const host = p.id === state.players[0]?.id && state.isHost && p.id === state.you ? ' host' : '';
    return `<div class="seat${p.online ? '' : ' offline'}${host}"><span class="avatar">${initial(p.name)}</span>${esc(p.name)}${p.id === state.you ? '<span class="pill">tu</span>' : ''}</div>`;
  });
  const free = Math.max(0, state.config.numPlayers - state.players.length);
  for (let i = 0; i < free; i++) taken.push('<div class="seat empty">posto libero</div>');
  return `<div class="seats">${taken.join('')}</div>`;
}

function lobby() {
  const cfg = state.config;
  const controls = state.isHost
    ? `<section class="panel">
         <h3>Impostazioni</h3>
         <div class="row2">
           <label class="field"><span>Giocatori</span><select id="cfgPlayers">${opts(Math.max(2, state.players.length), 10, cfg.numPlayers)}</select></label>
           <label class="field"><span>Turni a testa</span><select id="cfgTurns">${opts(1, 10, cfg.turnsPerPlayer)}</select></label>
         </div>
         <div class="actions">
           <button class="ghost" data-act="configure">Salva impostazioni</button>
           <button data-act="start" ${state.players.length === cfg.numPlayers ? '' : 'disabled'}>Inizia partita</button>
         </div>
         <p class="hint-line">${state.players.length === cfg.numPlayers ? 'Tutti pronti.' : `Servono ${cfg.numPlayers} giocatori per iniziare.`}</p>
       </section>`
    : `<section class="panel"><p class="hint-line" style="margin:0">In attesa che l'host avvii la partita: ${cfg.numPlayers} giocatori, ${cfg.turnsPerPlayer} turni a testa.</p></section>`;
  return `${title()}
    <section class="panel room-code">
      <div class="label">Codice stanza</div>
      <div class="code">${esc(state.code)}</div>
      <p class="muted" style="margin:6px 0 0">Condividi questo codice con gli altri</p>
      ${seats()}
    </section>
    ${controls}
    <p style="text-align:center"><button class="small danger" data-act="leave">Esci</button></p>`;
}

function guessBox() {
  if (state.turn.clueIndex < 1) return '<section class="panel"><p class="muted" style="margin:0">Aspetta il primo indizio per rispondere.</p></section>';
  if (state.guessedIds.includes(state.you)) return '<section class="panel"><p style="margin:0">Risposta inviata. In attesa del narratore.</p></section>';
  return `<section class="panel">
      <label class="field"><span>La tua risposta</span><input id="guessText" type="text" maxlength="60" placeholder="Chi è?"></label>
      <button data-act="guess">Invia risposta</button>
    </section>`;
}

// Telefono: indizi scritti uno sotto l'altro, coperti dal velo. Il narratore scorre il velo
// verso il basso sullo schermo: si scopre la riga successiva. Dopo il 5° indizio il velo copre il nome.
function phoneBlock() {
  const card = state.card;
  const accent = card.positive ? 'var(--green)' : 'var(--brick)';
  const shown = card.clues.length;
  const rows = Array.from({ length: CLUE_ROWS }, (_, i) => {
    const open = i < shown;
    return `<li class="row">
      <span class="num">${i + 1}</span>
      <span class="txt">${open ? esc(card.clues[i]) : ''}</span></li>`;
  }).join('');
  const named = Boolean(state.character);
  const nameRow = `<li class="row name ${named ? 'open' : ''}"><span class="num">?</span><span class="txt">${named ? esc(state.character) : ''}</span></li>`;
  const badge = `<span class="badge">${card.positive ? 'Personaggio positivo' : 'Personaggio negativo'}</span>`;
  const screenHead = `<div class="status"><span>Turno ${state.turn.number}/${state.turn.total}</span><span>${state.phase === 'approving' ? 'Rivelato' : `Indizi ${shown}/${CLUE_ROWS}`}</span></div>`;

  if (state.phase === 'approving') {
    return `<div class="phone"><div class="screen" style="--accent:${accent}">${screenHead}${badge}<ol class="rows">${rows}${nameRow}</ol></div></div>`;
  }
  const canSwipe = state.isNarrator && state.phase === 'turn';
  const onName = shown >= CLUE_ROWS;
  const hint = canSwipe
    ? (onName ? 'Scorri giù per rivelare il personaggio' : `Scorri giù per scoprire l'indizio ${shown + 1}`)
    : (onName ? 'Il narratore rivela il personaggio' : `Il narratore scopre l'indizio ${shown + 1}`);
  const sub = canSwipe ? 'Un gesto, un indizio' : 'Attendi il narratore';
  const tab = canSwipe ? '<div class="tab">SCORRI ↓</div>' : '<div class="tab ghost">IN ATTESA</div>';
  return `<div class="phone">
      <div class="screen ${canSwipe ? 'swipeable' : ''}" style="--accent:${accent}" data-cover="${shown}">
        ${screenHead}${badge}
        <ol class="rows">${rows}${nameRow}</ol>
        <div class="cover" id="cover">
          <span class="grip"></span>
          <span class="hint">${hint}</span>
          <span class="sub">${sub}</span>
          ${canSwipe ? '<span class="arrow">↓</span>' : ''}
        </div>
      </div>
      ${tab}
    </div>`;
}

function approvalBlock() {
  const rows = state.guesses.map((g) => {
    const pts = g.status === 'ok' ? 6 - g.clueIndex : 0;
    const verdict = state.isNarrator
      ? `<button class="small" data-act="decide" data-id="${g.id}" data-yes="1" ${g.status === 'ok' ? 'disabled' : ''}>✔</button>
         <button class="small danger" data-act="decide" data-id="${g.id}" data-yes="0" ${g.status === 'no' ? 'disabled' : ''}>✘</button>`
      : (g.status === 'ok' ? '<span class="verdict-ok">Corretta</span>' : g.status === 'no' ? '<span class="verdict-no">Errata</span>' : '<span class="muted">In attesa</span>');
    return `<tr><td>${esc(g.name)}</td><td>${esc(g.text)}</td><td>${g.clueIndex}</td><td>${pts}</td><td>${verdict}</td></tr>`;
  }).join('');
  const pending = state.guesses.some((g) => g.status === 'pending');
  const table = state.guesses.length
    ? `<table><tr><th>Giocatore</th><th>Risposta</th><th>Indizio</th><th>Pt</th><th></th></tr>${rows}</table>`
    : '<p class="muted" style="margin:0">Nessuna risposta.</p>';
  const close = state.isNarrator
    ? `<div class="actions" style="margin-top:12px"><button data-act="close" ${pending ? 'disabled' : ''}>Chiudi turno</button></div>`
    : '';
  return `<section class="panel"><h3>Risposte</h3>${table}${close}</section>`;
}

function turn() {
  const t = state.turn;
  const head = `<div class="turn-head"><h2>Turno ${t.number} di ${t.total}</h2>
    <p>Narratore: <b>${esc(nameOf(t.narratorId))}</b>${state.isNarrator ? ' (tu)' : ''}</p>
    ${state.previous ? `<p>Turno precedente: ${esc(state.previous)}</p>` : ''}</div>`;
  let body = phoneBlock();
  if (state.phase === 'turn') body += guessBox();
  else body += approvalBlock();
  return head + body + scores();
}

function ended() {
  const sorted = [...state.players].sort((a, b) => b.score - a.score);
  const list = sorted.map((p, i) => `<li class="scores"><span class="name">${i + 1}. ${esc(p.name)}</span><span class="pts">${p.score}</span></li>`).join('');
  return `${title()}<section class="panel"><h3>Partita finita</h3><ul class="scores end-list">${list}</ul></section>
    <button data-act="leave">Torna all'inizio</button>`;
}

function render() {
  if (!session) return (app.innerHTML = home());
  if (!state) return (app.innerHTML = '<p class="loading">Connessione in corso…</p>');
  const views = { lobby, turn, approving: turn, ended };
  app.innerHTML = views[state.phase]();
  placeCover(restCoverTop());
  bindCover();
}

// Velo: posizione di riposo = inizio della prima riga coperta (data-cover = righe già scoperte).
function screenEl() {
  return document.querySelector('.screen[data-cover]');
}

function rowAt(index) {
  return screenEl()?.querySelectorAll('.row')[index] ?? null;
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
  swipe = { y0: y, dy: 0, max: row ? row.offsetHeight : 66 };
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
  if (dy >= SWIPE_THRESHOLD) return commitSwipe();
  if (renderAfterSwipe) {
    renderAfterSwipe = false;
    return render();
  }
  placeCover(restCoverTop());
}

// Scorrimento completato: chiede al server la riga successiva (o il nome).
function commitSwipe() {
  if (busy || !state) return;
  busy = true;
  const next = rowAt(Number(screenEl()?.dataset.cover) + 1);
  if (next) placeCover(next.offsetTop);
  const done = (res) => {
    if (res && !res.ok) {
      busy = false;
      alert(res.error);
      render();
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

// Mouse (desktop): il movimento e il rilascio vengono ascoltati sul documento.
document.addEventListener('mousemove', (e) => swipe && swipeMove(e.clientY));
document.addEventListener('mouseup', () => swipe && swipeEnd());

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  switch (el.dataset.act) {
    case 'create': return createRoom();
    case 'join': return joinRoom();
    case 'leave': return clearSession();
    case 'configure':
      return send('configure', {
        numPlayers: Number(document.getElementById('cfgPlayers').value),
        turnsPerPlayer: Number(document.getElementById('cfgTurns').value),
      });
    case 'start': return send('start');
    case 'guess': return sendGuess();
    case 'decide': return send('decide', { guessId: el.dataset.id, approved: el.dataset.yes === '1' });
    case 'close': return send('closeTurn');
  }
});

function sendGuess() {
  const input = document.getElementById('guessText');
  send('guess', { text: input ? input.value : '' });
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'guessText') sendGuess();
});

render();
