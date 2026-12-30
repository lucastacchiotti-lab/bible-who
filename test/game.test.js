// Test di integrazione: avvia server.js e parla con due client socket.io.
// Esegui con: npm test
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');
const { io } = require('socket.io-client');

const ROOT = path.join(__dirname, '..');
let server;
let url;

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

function startServer(port) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['server.js'], {
      cwd: ROOT,
      env: { ...process.env, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    child.stdout.on('data', (buf) => {
      if (String(buf).includes('in ascolto')) resolve(child);
    });
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`server uscito con codice ${code}`)));
  });
}

function connect() {
  const sock = io(url, { forceNew: true, transports: ['websocket'] });
  sock.history = []; // tutti i payload 'state' ricevuti, per i controlli sulla privacy
  sock.last = null;
  sock.on('state', (s) => {
    sock.history.push(s);
    sock.last = s;
  });
  return new Promise((resolve) => sock.on('connect', () => resolve(sock)));
}

const emit = (sock, event, data = {}) =>
  new Promise((resolve) => sock.emit(event, data, (res) => resolve(res)));

async function waitFor(pred, what = 'condizione') {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`timeout: ${what}`);
}

// Crea stanza con 2 giocatori, 1 turno a testa, e avvia la partita.
async function startGame(turnsPerPlayer = 1) {
  const host = await connect();
  const guest = await connect();
  const created = await emit(host, 'create', { pin: '19142414', name: 'Anna', numPlayers: 2, turnsPerPlayer });
  assert.equal(created.ok, true);
  const joined = await emit(guest, 'join', { code: created.code, name: 'Bruno' });
  assert.equal(joined.ok, true);
  await waitFor(() => host.last?.players.length === 2, 'secondo giocatore visibile');
  const started = await emit(host, 'start');
  assert.equal(started.ok, true);
  await waitFor(() => host.last?.phase === 'turn', 'fase turn');
  await waitFor(() => guest.last?.phase === 'turn', 'fase turn per l\'ospite');
  const narratorId = host.last.turn.narratorId;
  const narrator = narratorId === created.playerId ? host : guest;
  const other = narrator === host ? guest : host;
  return { host, guest, narrator, other, code: created.code };
}

const close = (...socks) => socks.forEach((s) => s.disconnect());

// Un indizio successivo al primo richiede che gli altri passino (o abbiano già risposto).
// Il "pass" prima del primo indizio viene rifiutato dal server, quindi è innocuo.
const advance = async (g) => {
  await emit(g.other, 'pass');
  return emit(g.narrator, 'showClue');
};

before(async () => {
  const port = await freePort();
  url = `http://localhost:${port}`;
  server = await startServer(port);
});

after(() => server && server.kill());

test('creazione stanza: codice a 4 lettere e lobby', async () => {
  const host = await connect();
  const res = await emit(host, 'create', { pin: '19142414', name: 'Anna', numPlayers: 3, turnsPerPlayer: 2 });
  assert.equal(res.ok, true);
  assert.match(res.code, /^[A-HJ-NP-Z]{4}$/);
  await waitFor(() => host.last, 'stato iniziale');
  assert.equal(host.last.phase, 'lobby');
  assert.equal(host.last.isHost, true);
  close(host);
});

test('join: secondo giocatore entra e la stanza è in lobby', async () => {
  const host = await connect();
  const guest = await connect();
  const created = await emit(host, 'create', { pin: '19142414', name: 'Anna', numPlayers: 2, turnsPerPlayer: 1 });
  const res = await emit(guest, 'join', { code: created.code.toLowerCase(), name: 'Bruno' });
  assert.equal(res.ok, true);
  await waitFor(() => host.last?.players.length === 2, 'due giocatori');
  assert.equal(host.last.phase, 'lobby');
  close(host, guest);
});

test('join con codice inesistente viene rifiutato', async () => {
  const guest = await connect();
  const res = await emit(guest, 'join', { code: 'ZZZZ', name: 'Bruno' });
  assert.equal(res.ok, false);
  close(guest);
});

test('start: la fase diventa turn con narratore e 0 indizi', async () => {
  const g = await startGame();
  assert.equal(g.host.last.turn.clueIndex, 0);
  assert.equal(g.host.last.card.clues.length, 0);
  close(g.host, g.guest);
});

test('solo il narratore può mostrare indizi', async () => {
  const g = await startGame();
  const res = await emit(g.other, 'showClue');
  assert.equal(res.ok, false);
  close(g.host, g.guest);
});

test('5 showClue ok, il 6° viene rifiutato', async () => {
  const g = await startGame();
  for (let i = 1; i <= 5; i++) {
    const res = await advance(g);
    assert.equal(res.ok, true, `indizio ${i}`);
    await waitFor(() => g.other.last.card.clues.length === i, `indizio ${i} visibile`);
  }
  const sixth = await emit(g.narrator, 'showClue');
  assert.equal(sixth.ok, false);
  assert.equal(sixth.error, 'Indizi finiti');
  assert.equal(g.other.last.card.clues.length, 5);
  close(g.host, g.guest);
});

test('reveal rifiutato prima del 5° indizio', async () => {
  const g = await startGame();
  assert.equal((await emit(g.narrator, 'reveal')).ok, false, 'con 0 indizi');
  for (let i = 1; i <= 4; i++) await advance(g);
  await waitFor(() => g.narrator.last.turn.clueIndex === 4, '4 indizi');
  assert.equal((await emit(g.narrator, 'reveal')).ok, false, 'con 4 indizi');
  assert.equal(g.narrator.last.phase, 'turn');
  close(g.host, g.guest);
});

test('reveal ok dopo il 5° indizio; il nome compare solo in approving', async () => {
  const g = await startGame();
  for (let i = 1; i <= 5; i++) await advance(g);
  await waitFor(() => g.narrator.last.turn.clueIndex === 5, '5 indizi');
  await emit(g.other, 'pass');
  const res = await emit(g.narrator, 'reveal');
  assert.equal(res.ok, true);
  await waitFor(() => g.other.last.phase === 'approving', 'fase approving');
  assert.equal(typeof g.other.last.character, 'string');
  assert.ok(g.other.last.character.length > 0);
  close(g.host, g.guest);
});

test('il nome del personaggio non compare nei payload prima del reveal', async () => {
  const g = await startGame();
  for (let i = 1; i <= 5; i++) {
    await advance(g);
    await waitFor(() => g.other.last.card.clues.length === i, `indizio ${i}`);
  }
  await emit(g.other, 'pass');
  await emit(g.narrator, 'reveal');
  await waitFor(() => g.other.last.phase === 'approving', 'approving');

  const name = g.other.last.character;
  const turnStates = [...g.host.history, ...g.guest.history].filter((s) => s.phase === 'turn');
  assert.ok(turnStates.length > 0, 'ci sono stati di turn da controllare');
  for (const s of turnStates) {
    assert.equal(s.character, null, 'character deve essere null in turn');
    assert.equal(JSON.stringify(s).includes(`"${name}"`), false, 'nome presente in payload turn');
  }
  close(g.host, g.guest);
});

test('payload turn: niente deck, niente nome; indizi non scoperti visibili solo al narratore', async () => {
  const g = await startGame();
  const s = g.other.last;
  assert.equal(s.deck, undefined);
  assert.equal(s.card.name, undefined);
  assert.ok(['positive', 'negative', 'comparsa'].includes(s.card.alignment));
  assert.equal(s.card.allClues, null, 'l\'ospite non deve ricevere gli indizi non scoperti');
  assert.equal(s.card.clues.length, 0);
  const n = g.narrator.last;
  assert.equal(n.isNarrator, true);
  assert.equal(n.card.allClues.length, 5, 'il narratore riceve tutti gli indizi');
  assert.equal(n.card.clues.length, 0);
  close(g.host, g.guest);
});

test('anagrafica: 202 schede in tre livelli, valide', () => {
  const all = [];
  for (const lv of ['facile', 'medio', 'difficile']) {
    const cs = require(path.join(ROOT, 'data', `${lv}.json`));
    assert.ok(cs.length >= 60, `livello ${lv} troppo corto`);
    all.push(...cs);
  }
  assert.equal(all.length, 202);
  assert.equal(new Set(all.map((c) => c.name)).size, 202, 'nomi duplicati');
  for (const c of all) {
    assert.ok(['positive', 'negative', 'comparsa'].includes(c.alignment), `allineamento di ${c.name}`);
    assert.equal(c.clues.length, 5, `indizi di ${c.name}`);
    assert.ok(c.fonte && c.fonte.length > 0, `fonte di ${c.name}`);
  }
});

test('pagina /schede: senza PIN niente schede, con PIN elenco completo', async () => {
  const noPin = await (await fetch(`${url}/schede`)).text();
  assert.equal(noPin.includes('Abdia'), false);
  const withPin = await fetch(`${url}/schede?pin=19142414`);
  assert.equal(withPin.status, 200);
  const body = await withPin.text();
  assert.match(body, /Abdia/);
  assert.match(body, /Schede \(202\)/);
});

test('livello: scelta valida in creazione, schede insufficienti rifiutate', async () => {
  const sock = await connect();
  const badLevel = await emit(sock, 'create', { pin: '19142414', name: 'Anna', numPlayers: 2, turnsPerPlayer: 1, level: 'impossibile' });
  assert.equal(badLevel.ok, false);
  const tooMany = await emit(sock, 'create', { pin: '19142414', name: 'Anna', numPlayers: 10, turnsPerPlayer: 10, level: 'facile' });
  assert.equal(tooMany.ok, false);
  assert.match(tooMany.error, /schede/);
  const ok = await emit(sock, 'create', { pin: '19142414', name: 'Anna', numPlayers: 2, turnsPerPlayer: 2, level: 'facile' });
  assert.equal(ok.ok, true);
  await waitFor(() => sock.last?.config?.level === 'facile', 'livello nello stato');
  close(sock);
});

test('gating: indizio 2 solo dopo che l\'altro ha risposto o passato', async () => {
  const g = await startGame();
  await emit(g.narrator, 'showClue');
  await waitFor(() => g.narrator.last.turn.clueIndex === 1, 'indizio 1');
  const blocked = await emit(g.narrator, 'showClue');
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /Aspetta/);
  assert.equal((await emit(g.other, 'pass')).ok, true);
  assert.equal((await emit(g.narrator, 'showClue')).ok, true);
  close(g.host, g.guest);
});

test('passo: solo non narratore, solo dopo il 1° indizio, non dopo una risposta', async () => {
  const g = await startGame();
  assert.equal((await emit(g.other, 'pass')).ok, false, 'prima del primo indizio');
  assert.equal((await emit(g.narrator, 'pass')).ok, false, 'il narratore non passa');
  await emit(g.narrator, 'showClue');
  await waitFor(() => g.narrator.last.turn.clueIndex === 1, 'indizio 1');
  assert.equal((await emit(g.other, 'guess', { text: 'Noè' })).ok, true);
  assert.equal((await emit(g.other, 'pass')).ok, false, 'dopo aver risposto');
  close(g.host, g.guest);
});

test('reveal bloccato finché l\'altro non ha risposto o passato', async () => {
  const g = await startGame();
  for (let i = 1; i <= 5; i++) await advance(g);
  await waitFor(() => g.narrator.last.turn.clueIndex === 5, '5 indizi');
  const blocked = await emit(g.narrator, 'reveal');
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /Aspetta/);
  await emit(g.other, 'pass');
  assert.equal((await emit(g.narrator, 'reveal')).ok, true);
  close(g.host, g.guest);
});

test('risposta: rifiutata prima del 1° indizio, ok dopo', async () => {
  const g = await startGame();
  assert.equal((await emit(g.other, 'guess', { text: 'Noè' })).ok, false);
  await emit(g.narrator, 'showClue');
  await waitFor(() => g.other.last.turn.clueIndex === 1, 'indizio 1');
  assert.equal((await emit(g.other, 'guess', { text: 'Noè' })).ok, true);
  assert.equal((await emit(g.other, 'guess', { text: 'Mosè' })).ok, false, 'seconda risposta nello stesso turno');
  close(g.host, g.guest);
});

// Punteggio: risposta corretta all'indizio k vale 6-k (5,4,3,2,1).
for (let k = 1; k <= 5; k++) {
  test(`punteggio: risposta corretta all'indizio ${k} vale ${6 - k} pt`, async () => {
    const g = await startGame();
    for (let i = 1; i <= k; i++) {
      await advance(g);
    }
    await waitFor(() => g.other.last.turn.clueIndex === k, `indizio ${k}`);
    await emit(g.other, 'guess', { text: 'risposta' });
    for (let i = k + 1; i <= 5; i++) await advance(g);
    await waitFor(() => g.narrator.last.turn.clueIndex === 5, '5 indizi');
    await emit(g.narrator, 'reveal');
    await waitFor(() => g.narrator.last.phase === 'approving', 'approving');
    const guessId = g.narrator.last.guesses[0].id;
    assert.equal((await emit(g.narrator, 'decide', { guessId, approved: true })).ok, true);
    assert.equal((await emit(g.narrator, 'closeTurn')).ok, true);
    await waitFor(() => g.other.last.phase === 'turn' || g.other.last.phase === 'ended', 'turno chiuso');
    const scorer = g.other.last.players.find((p) => p.id === g.other.last.you);
    assert.equal(scorer.score, 6 - k);
    close(g.host, g.guest);
  });
}

test('creare una stanza richiede il PIN corretto', async () => {
  const sock = await connect();
  const wrong = await emit(sock, 'create', { pin: '0000', name: 'Anna', numPlayers: 2, turnsPerPlayer: 1 });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /PIN/);
  const none = await emit(sock, 'create', { name: 'Anna', numPlayers: 2, turnsPerPlayer: 1 });
  assert.equal(none.ok, false);
  close(sock);
});

test('tutti hanno risposto (senza passo): un solo scorrimento porta alla rivelazione', async () => {
  const g = await startGame();
  await emit(g.narrator, 'showClue');
  await waitFor(() => g.narrator.last.turn.clueIndex === 1, 'indizio 1');
  await emit(g.other, 'guess', { text: 'risposta' });
  await emit(g.narrator, 'guess', { text: 'risposta' });
  assert.equal((await emit(g.narrator, 'showClue')).ok, true);
  await waitFor(() => g.other.last.phase === 'approving', 'rivelazione');
  close(g.host, g.guest);
});

test('tutti tranne il narratore hanno risposto: si scorre indizio per indizio, niente rivelazione', async () => {
  const g = await startGame();
  await emit(g.narrator, 'showClue');
  await waitFor(() => g.narrator.last.turn.clueIndex === 1, 'indizio 1');
  await emit(g.other, 'guess', { text: 'risposta' });
  assert.equal((await emit(g.narrator, 'showClue')).ok, true);
  await waitFor(() => g.other.last.turn.clueIndex === 2, 'indizio 2');
  assert.equal(g.other.last.phase, 'turn');
  close(g.host, g.guest);
});
