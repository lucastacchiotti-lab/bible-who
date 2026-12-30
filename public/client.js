const socket = io();
const app = document.getElementById('app');
const KEY = 'bibleWho';
let session = JSON.parse(localStorage.getItem(KEY) || 'null'); // { code, playerId }
let state = null;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const opts = (from, to, selected) => {
  let html = '';
  for (let i = from; i <= to; i++) html += `<option value="${i}" ${i === selected ? 'selected' : ''}>${i}</option>`;
  return html;
};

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
  const name = document.getElementById('name').value;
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
  pullBusy = false; // lo stato nuovo arriva dopo l'azione: si può tirare di nuovo
  if (pullDrag) return renderAfterDrag = true; // non ricostruire il DOM mentre si trascina
  render();
});

function home() {
  return `
    <h1>Bible Who?</h1>
    <div class="box">
      <h3>Crea una stanza</h3>
      <label>Nome <input id="name" type="text" maxlength="20"></label>
      <label>Giocatori
        <select id="numPlayers">${opts(2, 10, 4)}</select></label>
      <label>Turni a testa
        <select id="turnsPerPlayer">${opts(1, 10, 2)}</select></label>
      <div><button data-act="create">Crea stanza</button></div>
    </div>
    <div class="box">
      <h3>Entra in una stanza</h3>
      <label>Codice <input id="code" type="text" maxlength="4" style="text-transform:uppercase"></label>
      <div><button data-act="join">Entra</button></div>
    </div>`;
}

function scores() {
  const list = state.players
    .map((p) => {
      const tags = [];
      if (state.turn && p.id === state.turn.narratorId) tags.push('narratore');
      if (state.guessedIds?.includes(p.id) && state.phase === 'turn') tags.push('risposta inviata');
      if (!p.online) tags.push('offline');
      return `<li class="${p.id === state.you ? 'me' : ''}">${esc(p.name)} — <b>${p.score}</b> pt <span class="muted">${tags.join(', ')}</span></li>`;
    })
    .join('');
  return `<div class="box"><h3>Punteggi</h3><ul class="players">${list}</ul></div>`;
}

function lobby() {
  const cfg = state.config;
  const controls = state.isHost
    ? `<div class="box">
         <label>Giocatori <select id="cfgPlayers">${opts(Math.max(2, state.players.length), 10, cfg.numPlayers)}</select></label>
         <label>Turni a testa <select id="cfgTurns">${opts(1, 10, cfg.turnsPerPlayer)}</select></label>
         <div>
           <button data-act="configure">Salva impostazioni</button>
           <button data-act="start">Inizia partita</button>
         </div>
         <p class="muted">Si inizia quando ci sono ${cfg.numPlayers} giocatori.</p>
       </div>`
    : `<p>In attesa che l'host avvii la partita (${cfg.numPlayers} giocatori, ${cfg.turnsPerPlayer} turni a testa).</p>`;
  return `<h2>Stanza ${esc(state.code)}</h2>
    <p>Condividi il codice con gli altri. ${state.players.length}/${cfg.numPlayers} giocatori.</p>
    ${scores()}${controls}`;
}

const CLUE_SLOTS = 5;
const PULL_THRESHOLD = 60; // px di trascinamento verso il basso per tirare la linguetta

function cluesBlock() {
  const card = state.card;
  if (!card) return '';
  const badge = card.positive ? '<span class="badge pos">Personaggio positivo</span>' : '<span class="badge neg">Personaggio negativo</span>';
  const accent = card.positive ? '#2f5d3a' : '#8b3a2b';
  const shown = card.clues.length;
  const slots = Array.from({ length: CLUE_SLOTS }, (_, i) => {
    const open = i < shown;
    return `<li class="slot ${open ? 'open' : 'closed'}"><span class="num">${i + 1}</span><span class="txt">${open ? esc(card.clues[i]) : '—'}</span></li>`;
  }).join('');
  const named = Boolean(state.character);
  const nameSlot = `<li class="slot name ${named ? 'open' : 'closed'}"><span class="num">?</span><span class="txt">${named ? esc(state.character) : '—'}</span></li>`;
  const pull = state.isNarrator && state.phase === 'turn' ? pullTab() : '';
  return `<div class="box card" style="--accent:${accent}">${badge}
    <div class="card-row"><ol class="slots">${slots}${nameSlot}</ol>${pull}</div></div>`;
}

function pullTab() {
  const label = state.turn.clueIndex < CLUE_SLOTS
    ? `<small>Indizio ${state.turn.clueIndex + 1}</small>`
    : '<small>Rivela</small>';
  return `<button class="pull" id="pull" aria-label="Tira per mostrare il prossimo indizio o rivelare il personaggio"><span class="arrow">↓</span>${label}</button>`;
}

function guessBox() {
  if (state.turn.clueIndex < 1) return '<p class="muted">Aspetta il primo indizio per rispondere.</p>';
  if (state.guessedIds.includes(state.you)) return '<p>Risposta inviata. In attesa del narratore.</p>';
  return `<div class="box">
      <input id="guessText" type="text" maxlength="60" placeholder="Chi è?">
      <button data-act="guess">Invia</button>
    </div>`;
}

function approvalBlock() {
  const rows = state.guesses.map((g) => {
    const pts = g.status === 'ok' ? 6 - g.clueIndex : 0;
    const verdict = state.isNarrator
      ? `<button class="small" data-act="decide" data-id="${g.id}" data-yes="1" ${g.status === 'ok' ? 'disabled' : ''}>✔</button>
         <button class="small no" data-act="decide" data-id="${g.id}" data-yes="0" ${g.status === 'no' ? 'disabled' : ''}>✘</button>`
      : (g.status === 'ok' ? 'Corretta' : g.status === 'no' ? 'Errata' : 'In attesa');
    return `<tr><td>${esc(g.name)}</td><td>${esc(g.text)}</td><td>${g.clueIndex}</td><td>${pts}</td><td>${verdict}</td></tr>`;
  }).join('');
  const pending = state.guesses.some((g) => g.status === 'pending');
  const table = state.guesses.length
    ? `<table><tr><th>Giocatore</th><th>Risposta</th><th>Indizio</th><th>Pt</th><th></th></tr>${rows}</table>`
    : '<p class="muted">Nessuna risposta.</p>';
  const close = state.isNarrator
    ? `<div><button data-act="close" ${pending ? 'disabled' : ''}>Chiudi turno</button></div>`
    : '';
  return `<div class="box"><h3>Personaggio: ${esc(state.character)}</h3>${table}${close}</div>`;
}

function turn() {
  const t = state.turn;
  const header = `<h2>Turno ${t.number}/${t.total}</h2>
    <p>Narratore: <b>${esc(nameOf(t.narratorId))}</b>${state.isNarrator ? ' (tu)' : ''}</p>
    ${state.previous ? `<p class="muted">Turno precedente: ${esc(state.previous)}</p>` : ''}`;
  let body = cluesBlock();
  if (state.phase === 'turn') {
    body += guessBox();
  } else if (state.phase === 'approving') {
    body += approvalBlock();
  }
  return header + body + scores();
}

function ended() {
  const sorted = [...state.players].sort((a, b) => b.score - a.score);
  const list = sorted.map((p, i) => `<li>${i + 1}. ${esc(p.name)} — <b>${p.score}</b> pt</li>`).join('');
  return `<h2>Partita finita</h2><div class="box"><ol>${list}</ol></div>
    <button data-act="leave">Torna all'inizio</button>`;
}

function render() {
  if (!session) return (app.innerHTML = home());
  if (!state) return (app.innerHTML = '<p>Connessione in corso…</p>');
  const views = { lobby, turn: turn, approving: turn, ended };
  app.innerHTML = `${views[state.phase]()}
    <p><button class="small" data-act="leave">Esci</button></p>`;
  bindPull();
}

// Linguetta del narratore: trascinando in basso di PULL_THRESHOLD px oppure toccando, si fa un'azione.
// Su tastiera (click con detail 0) fa la stessa cosa. Il drag non genera un secondo click.
let pullDrag = null;
let pullBusy = false;
let renderAfterDrag = false;

function pullAction() {
  if (pullBusy || !state) return;
  pullBusy = true;
  const done = (res) => {
    if (res && !res.ok) {
      pullBusy = false;
      alert(res.error);
    }
  };
  if (state.turn.clueIndex < CLUE_SLOTS) socket.emit('showClue', {}, done);
  else socket.emit('reveal', {}, done);
}

function bindPull() {
  const el = document.getElementById('pull');
  if (!el) return;
  el.addEventListener('pointerdown', (e) => {
    pullDrag = { x: e.clientX, y: e.clientY, fired: false };
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener('pointermove', (e) => {
    if (!pullDrag || pullDrag.fired) return;
    const dy = Math.max(0, e.clientY - pullDrag.y);
    el.style.transform = `translateY(${Math.min(dy, PULL_THRESHOLD)}px)`;
    if (dy >= PULL_THRESHOLD) {
      pullDrag.fired = true;
      pullAction();
    }
  });
  const endDrag = (e) => {
    if (!pullDrag) return;
    const moved = Math.hypot(e.clientX - pullDrag.x, e.clientY - pullDrag.y);
    const fired = pullDrag.fired;
    pullDrag = null;
    el.style.transform = '';
    if (!fired && e.type === 'pointerup' && moved < 10) pullAction(); // tocco semplice
    if (renderAfterDrag) {
      renderAfterDrag = false;
      render();
    }
  };
  el.addEventListener('pointerup', endDrag);
  el.addEventListener('pointercancel', endDrag);
  el.addEventListener('click', (e) => {
    if (e.detail === 0) pullAction(); // attivazione da tastiera
  });
}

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
