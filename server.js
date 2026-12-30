const path = require('path');
const fs = require('fs');
const http = require('http');
const crypto = require('crypto');
const express = require('express');
const { Server } = require('socket.io');

// Tre file di schede, uno per livello (facile, medio, difficile). Ogni scheda riceve un id unico.
const LEVELS = ['facile', 'medio', 'difficile'];
const LEVEL_CHOICES = [...LEVELS, 'misto'];
const CHARACTERS = LEVELS.flatMap((livello) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, 'data', `${livello}.json`), 'utf8')).map((c) => ({ ...c, livello })),
);
CHARACTERS.forEach((c, i) => { c.id = i + 1; });
const cardsFor = (level) => (level === 'misto' ? CHARACTERS : CHARACTERS.filter((c) => c.livello === level));
const CLUES_PER_CARD = 5;
const MIN_PLAYERS = 2;
const MAX_PLAYERS = 10;
const MAX_TURNS = 10;
const ROOM_TTL_MS = 30 * 60 * 1000;
// PIN per creare le stanze: solo chi lo conosce può crearne. Su Render si può cambiare con la variabile CREATE_PIN.
const CREATE_PIN = process.env.CREATE_PIN || '19142414';

const app = express();
app.use(express.static(path.join(__dirname, 'public')));
const server = http.createServer(app);
const io = new Server(server);
const rooms = new Map();

const randomId = () => crypto.randomUUID();
const cleanName = (s) => String(s || '').trim().slice(0, 20);
const reply = (ack, data = {}) => typeof ack === 'function' && ack({ ok: true, ...data });
const fail = (ack, error) => typeof ack === 'function' && ack({ ok: false, error });

function makeCode() {
  const letters = 'ABCDEFGHJKMNPQRSTUVWXYZ';
  let code;
  do {
    code = Array.from({ length: 4 }, () => letters[crypto.randomInt(letters.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function newRoom(numPlayers, turnsPerPlayer, level) {
  return {
    code: makeCode(),
    phase: 'lobby', // lobby | turn | approving | ended
    hostId: null,
    numPlayers,
    turnsPerPlayer,
    level,
    players: [],
    deck: [],
    turnCount: 0,
    clueIndex: 0,
    card: null,
    guesses: [],
    passed: new Set(), // chi ha premuto "Passo" sull'indizio corrente
    lastName: null,
    timer: null,
  };
}

const totalTurns = (r) => r.numPlayers * r.turnsPerPlayer;
const narrator = (r) => r.players[r.turnCount % r.players.length];
// Giocatori che devono ancora rispondere o passare sull'indizio corrente (il narratore escluso)
function waitingFor(r) {
  const answered = new Set(r.guesses.map((g) => g.playerId));
  const nar = narrator(r);
  return r.players.filter((p) => p.id !== nar.id && !answered.has(p.id) && !r.passed.has(p.id));
}

function startTurn(r) {
  r.card = r.deck[r.turnCount];
  r.clueIndex = 0;
  r.guesses = [];
  r.passed = new Set();
  r.phase = 'turn';
}

function publicGuess(g) {
  return { id: g.id, playerId: g.playerId, name: g.name, text: g.text, clueIndex: g.clueIndex, status: g.status };
}

function viewFor(r, playerId) {
  const inTurn = r.phase === 'turn' || r.phase === 'approving';
  const narr = inTurn ? narrator(r) : null;
  const reveal = r.phase === 'approving';
  return {
    code: r.code,
    phase: r.phase,
    you: playerId,
    isHost: r.hostId === playerId,
    isNarrator: narr?.id === playerId,
    config: { numPlayers: r.numPlayers, turnsPerPlayer: r.turnsPerPlayer, level: r.level },
    players: r.players.map((p) => ({ id: p.id, name: p.name, score: p.score, online: Boolean(p.socketId) })),
    turn: narr
      ? {
          number: r.turnCount + 1,
          total: totalTurns(r),
          narratorId: narr.id,
          clueIndex: r.clueIndex,
          passedIds: [...r.passed],
          waitingIds: waitingFor(r).map((p) => p.id),
        }
      : null,
    // clues: solo quelli scoperti. allClues: tutti, ma solo al narratore durante il turno (serve per il velo che scorre)
    card: inTurn && r.card
      ? {
          alignment: r.card.alignment,
          clues: r.card.clues.slice(0, r.clueIndex),
          allClues: reveal ? null : narr?.id === playerId ? r.card.clues : null,
        }
      : null,
    character: reveal && r.card ? r.card.name : null,
    previous: r.lastName,
    guessedIds: r.guesses.map((g) => g.playerId),
    guesses: reveal
      ? r.guesses.map(publicGuess)
      : r.guesses.filter((g) => g.playerId === playerId).map(publicGuess),
  };
}

function broadcast(r) {
  for (const p of r.players) {
    if (p.socketId) io.to(p.socketId).emit('state', viewFor(r, p.id));
  }
}

function scheduleCleanup(r) {
  clearTimeout(r.timer);
  r.timer = setTimeout(() => rooms.delete(r.code), ROOM_TTL_MS);
}

io.on('connection', (socket) => {
  let roomCode = null;
  let playerId = null;
  const room = () => rooms.get(roomCode);
  const me = () => room()?.players.find((p) => p.id === playerId);
  const isHost = () => room()?.hostId === playerId;
  const isNarrator = () => {
    const r = room();
    return Boolean(r && (r.phase === 'turn' || r.phase === 'approving') && narrator(r).id === playerId);
  };

  socket.on('create', ({ name, numPlayers, turnsPerPlayer, level = 'misto', pin } = {}, ack) => {
    if (String(pin ?? '') !== CREATE_PIN) return fail(ack, 'PIN non valido');
    const nm = cleanName(name);
    const n = Number(numPlayers);
    const t = Number(turnsPerPlayer);
    if (!nm) return fail(ack, 'Inserisci un nome');
    if (!Number.isInteger(n) || n < MIN_PLAYERS || n > MAX_PLAYERS) return fail(ack, `Giocatori: da ${MIN_PLAYERS} a ${MAX_PLAYERS}`);
    if (!Number.isInteger(t) || t < 1 || t > MAX_TURNS) return fail(ack, `Turni a testa: da 1 a ${MAX_TURNS}`);
    if (!LEVEL_CHOICES.includes(level)) return fail(ack, 'Livello non valido');
    if (n * t > cardsFor(level).length) return fail(ack, `Servono ${n * t} schede, nel livello scelto ce ne sono ${cardsFor(level).length}`);

    const r = newRoom(n, t, level);
    rooms.set(r.code, r);
    const pid = randomId();
    r.hostId = pid;
    r.players.push({ id: pid, name: nm, score: 0, socketId: socket.id });
    roomCode = r.code;
    playerId = pid;
    reply(ack, { code: r.code, playerId: pid });
    broadcast(r);
  });

  socket.on('join', ({ code, name, playerId: savedId } = {}, ack) => {
    const r = rooms.get(String(code || '').toUpperCase().trim());
    if (!r) return fail(ack, 'Saletta non trovata');
    let p = savedId ? r.players.find((x) => x.id === savedId) : null;
    if (!p) {
      if (r.phase !== 'lobby') return fail(ack, 'Partita già iniziata');
      const nm = cleanName(name);
      if (!nm) return fail(ack, 'Inserisci un nome');
      if (r.players.length >= r.numPlayers) return fail(ack, 'Saletta piena');
      p = { id: randomId(), name: nm, score: 0, socketId: null };
      r.players.push(p);
    }
    p.socketId = socket.id;
    roomCode = r.code;
    playerId = p.id;
    clearTimeout(r.timer);
    reply(ack, { code: r.code, playerId: p.id });
    broadcast(r);
  });

  socket.on('configure', ({ numPlayers, turnsPerPlayer, level } = {}, ack) => {
    const r = room();
    if (!r || !isHost() || r.phase !== 'lobby') return fail(ack, 'Non consentito');
    const n = Number(numPlayers);
    const t = Number(turnsPerPlayer);
    const lv = level ?? r.level;
    if (!Number.isInteger(n) || n < Math.max(MIN_PLAYERS, r.players.length) || n > MAX_PLAYERS) return fail(ack, 'Numero giocatori non valido');
    if (!Number.isInteger(t) || t < 1 || t > MAX_TURNS) return fail(ack, 'Turni non validi');
    if (!LEVEL_CHOICES.includes(lv)) return fail(ack, 'Livello non valido');
    if (n * t > cardsFor(lv).length) return fail(ack, `Servono ${n * t} schede, nel livello scelto ce ne sono ${cardsFor(lv).length}`);
    r.numPlayers = n;
    r.turnsPerPlayer = t;
    r.level = lv;
    reply(ack);
    broadcast(r);
  });

  socket.on('start', (_, ack) => {
    const r = room();
    if (!r || !isHost() || r.phase !== 'lobby') return fail(ack, 'Non consentito');
    if (r.players.length !== r.numPlayers) return fail(ack, `Giocatori: ${r.players.length}/${r.numPlayers}`);
    shuffle(r.players);
    r.deck = shuffle([...cardsFor(r.level)]).slice(0, totalTurns(r));
    r.turnCount = 0;
    startTurn(r);
    reply(ack);
    broadcast(r);
  });

  socket.on('showClue', (_, ack) => {
    const r = room();
    if (!r || r.phase !== 'turn' || !isNarrator()) return fail(ack, 'Non consentito');
    if (r.clueIndex >= CLUES_PER_CARD) return fail(ack, 'Indizi finiti');
    // Dal secondo indizio in poi, il narratore aspetta che tutti abbiano risposto o passato
    if (r.clueIndex >= 1 && waitingFor(r).length) return fail(ack, 'Aspetta che tutti rispondano o passino');
    // Se hanno risposto proprio tutti, narratore compreso (nessun passo), si va direttamente alla rivelazione.
    // Altrimenti si scorre indizio per indizio finché anche il narratore non risponde.
    const allAnswered = r.clueIndex >= 1 && r.players.every((p) => r.guesses.some((g) => g.playerId === p.id));
    if (allAnswered) {
      r.clueIndex = CLUES_PER_CARD;
      r.phase = 'approving';
    } else {
      r.clueIndex++;
    }
    r.passed = new Set();
    reply(ack);
    broadcast(r);
  });

  socket.on('pass', (_, ack) => {
    const r = room();
    const p = me();
    if (!r || !p || r.phase !== 'turn' || isNarrator()) return fail(ack, 'Non consentito');
    if (r.clueIndex < 1) return fail(ack, 'Aspetta il primo indizio');
    if (r.guesses.some((g) => g.playerId === p.id)) return fail(ack, 'Hai già risposto in questo turno');
    r.passed.add(p.id);
    reply(ack);
    broadcast(r);
  });

  socket.on('guess', ({ text } = {}, ack) => {
    const r = room();
    const p = me();
    if (!r || !p || r.phase !== 'turn') return fail(ack, 'Non consentito');
    if (r.clueIndex < 1) return fail(ack, 'Aspetta il primo indizio');
    const t = String(text || '').trim().slice(0, 60);
    if (!t) return fail(ack, 'Scrivi una risposta');
    if (r.guesses.some((g) => g.playerId === p.id)) return fail(ack, 'Hai già risposto in questo turno');
    r.guesses.push({ id: randomId(), playerId: p.id, name: p.name, text: t, clueIndex: r.clueIndex, status: 'pending' });
    reply(ack);
    broadcast(r);
  });

  socket.on('reveal', (_, ack) => {
    const r = room();
    if (!r || r.phase !== 'turn' || !isNarrator()) return fail(ack, 'Non consentito');
    if (r.clueIndex < CLUES_PER_CARD) return fail(ack, `Mostra tutti gli indizi (${CLUES_PER_CARD}) prima di rivelare`);
    if (waitingFor(r).length) return fail(ack, 'Aspetta che tutti rispondano o passino');
    r.phase = 'approving';
    reply(ack);
    broadcast(r);
  });

  socket.on('decide', ({ guessId, approved } = {}, ack) => {
    const r = room();
    if (!r || r.phase !== 'approving' || !isNarrator()) return fail(ack, 'Non consentito');
    const g = r.guesses.find((x) => x.id === guessId);
    if (!g) return fail(ack, 'Risposta non trovata');
    g.status = approved ? 'ok' : 'no';
    reply(ack);
    broadcast(r);
  });

  socket.on('closeTurn', (_, ack) => {
    const r = room();
    if (!r || r.phase !== 'approving' || !isNarrator()) return fail(ack, 'Non consentito');
    if (r.guesses.some((g) => g.status === 'pending')) return fail(ack, 'Decidi tutte le risposte');
    for (const g of r.guesses) {
      if (g.status !== 'ok') continue;
      const p = r.players.find((x) => x.id === g.playerId);
      if (p) p.score += CLUES_PER_CARD + 1 - g.clueIndex;
    }
    r.lastName = r.card.name;
    r.turnCount++;
    if (r.turnCount >= totalTurns(r)) {
      r.phase = 'ended';
      r.card = null;
      r.guesses = [];
    } else {
      startTurn(r);
    }
    reply(ack);
    broadcast(r);
  });

  socket.on('disconnect', () => {
    const r = room();
    if (!r) return;
    const p = me();
    if (p && p.socketId === socket.id) p.socketId = null;
    broadcast(r);
    if (r.players.every((x) => !x.socketId)) scheduleCleanup(r);
  });
});

// Pagina di revisione delle schede, protetta dallo stesso PIN di creazione stanza
const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
app.get('/schede', (req, res) => {
  res.type('html');
  if (String(req.query.pin ?? '') !== CREATE_PIN) {
    return res.send('<!doctype html><meta charset="utf-8"><title>Schede</title><body style="font-family:sans-serif;padding:20px"><form method="get"><label>PIN <input name="pin" type="password" autofocus></label> <button>Apri</button></form>');
  }
  const blocks = LEVELS.map((lv) => {
    const cards = CHARACTERS.filter((c) => c.livello === lv).map((c) => `
      <tr><td>${c.id}</td><td><b>${esc(c.name)}</b><br><small>${esc(c.alignment)} · ${esc(c.fonte)}</small></td>
      <td><ol>${c.clues.map((x) => `<li>${esc(x)}</li>`).join('')}</ol></td></tr>`).join('');
    return `<h2>${lv} (${CHARACTERS.filter((c) => c.livello === lv).length})</h2><table border="1" cellpadding="6" style="border-collapse:collapse;font-family:sans-serif;font-size:14px"><tr><th>id</th><th>Personaggio</th><th>Indizi</th></tr>${cards}</table>`;
  }).join('');
  res.send(`<!doctype html><meta charset="utf-8"><title>Schede Bible Who?</title><body style="font-family:sans-serif;padding:16px"><h1>Schede (${CHARACTERS.length})</h1>${blocks}`);
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Bible Who? in ascolto su porta ${PORT}`));
