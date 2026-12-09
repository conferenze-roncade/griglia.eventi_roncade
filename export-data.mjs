// Scarica tutti gli eventi e le locandine da un'agenda già pubblicata (Netlify o locale).
// Uso:  APP_URL=https://tuosito.netlify.app APP_PASSWORD=... node scripts/export-data.mjs [cartella]
// Crea:  <cartella>/dati.json  e  <cartella>/locandine/<id>.<estensione>
import fs from 'node:fs';
import path from 'node:path';

const base = (process.env.APP_URL || 'http://localhost:8888').replace(/\/$/, '');
const pw = process.env.APP_PASSWORD;
const out = path.resolve(process.argv[2] || 'dati-esportati');
if (!pw) { console.error('Imposta APP_PASSWORD.'); process.exit(1); }

const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-agenda': '1' }, body: JSON.stringify({ password: pw }) });
if (!login.ok) { console.error('Accesso rifiutato (' + login.status + ').'); process.exit(1); }
const cookie = (login.headers.get('set-cookie') || '').split(';')[0];
const get = (p) => fetch(base + p, { headers: { cookie, 'x-agenda': '1' } });

const r = await get('/api/backup');
if (!r.ok) { console.error('Esportazione non riuscita (' + r.status + ').'); process.exit(1); }
const data = await r.json();
fs.mkdirSync(path.join(out, 'locandine'), { recursive: true });
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
const ids = new Set();
for (const e of data.events) for (const k of ['posterId', 'thumbId']) if (e.data[k]) ids.add(e.data[k]);
let n = 0;
for (const id of ids) {
  const a = await get('/_blob/' + id);
  if (!a.ok) { console.warn('Locandina non trovata:', id); continue; }
  const ext = EXT[(a.headers.get('content-type') || '').split(';')[0]] || 'bin';
  fs.writeFileSync(path.join(out, 'locandine', id + '.' + ext), Buffer.from(await a.arrayBuffer()));
  n++;
}
fs.writeFileSync(path.join(out, 'dati.json'), JSON.stringify(data, null, 2));
console.log(`Esportati ${data.events.length} eventi e ${n} file in ${out}`);
