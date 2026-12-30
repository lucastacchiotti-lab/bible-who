# Bible Who?

Gioco a turni a tema biblico: il narratore scopre gli indizi uno alla volta, gli altri indovinano. Punti: 5 pt al primo indizio, poi 4, 3, 2, 1.

## Avvio in locale
    npm install
    npm start
Apri http://localhost:3000

## Pubblicazione su Render
- New → Web Service → collega la repo GitHub
- Build command: `npm install`
- Start command: `node server.js`
- Piano Free (va in pausa dopo circa 15 minuti senza attività)

## Personaggi
`data/characters.json`: 100 personaggi, 5 indizi ciascuno, campo `fonte` da verificare su jw.org o nelle pubblicazioni prima dell'uso.
Campi: `id`, `name`, `positive` (true/false), `clues` (5 stringhe, dal più vago al più esplicito), `fonte`.

## Stato
Le partite vivono in memoria: se il server si riavvia, le partite spariscono.
