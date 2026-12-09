// Importa eventi e locandine in un'agenda (Netlify o locale). Non cancella nulla: gli eventi con lo stesso id vengono sovrascritti.
// Uso:  APP_URL=https://tuosito.netlify.app APP_PASSWORD=... node scripts/import-data.mjs [cartella]
// La cartella contiene  dati.json  e  locandine/<id>.<estensione>  (il formato prodotto da export-data.mjs).
import fs from 'node:fs';
import path from 'node:path';

const base = (process.env.APP_URL || 'http://localhost:8888').replace(/\/$/, '');
const pw = process.env.APP_PASSWORD;
const dir = path.resolve(process.argv[2] || 'dati-esportati');
if (!pw) { console.error('Imposta APP_PASSWORD.'); process.exit(1); }
const data = JSON.parse(fs.readFileSync(path.join(dir, 'dati.json'), 'utf8'));

const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-agenda': '1' }, body: JSON.stringify({ password: pw }) });
if (!login.ok) { console.error('Accesso rifiutato (' + login.status + ').'); process.exit(1); }
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];

const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };
const posters = path.join(dir, 'locandine');
let files = 0;
if (fs.existsSync(posters)) {
  for (const f of fs.readdirSync(posters)) {
    const m = f.match(/^([0-9a-f]{32})\.(\w+)$/);
    if (!m || !TYPES[m[2].toLowerCase()]) continue;
    const r = await fetch(base + '/api/assets', { method: 'POST', headers: { cookie, 'x-agenda': '1', 'content-type': TYPES[m[2].toLowerCase()], 'x-asset-id': m[1] }, body: fs.readFileSync(path.join(posters, f)) });
    if (!r.ok) { console.error('Locandina non importata:', f, r.status, await r.text()); process.exit(1); }
    files++;
  }
}
const r = await fetch(base + '/api/backup', { method: 'POST', headers: { cookie, 'x-agenda': '1', 'content-type': 'application/json' }, body: JSON.stringify({ events: data.events || [], settings: data.settings || null }) });
if (!r.ok) { console.error('Importazione non riuscita:', r.status, await r.text()); process.exit(1); }
console.log(`Importati ${(data.events || []).length} eventi e ${files} locandine in ${base}`);
