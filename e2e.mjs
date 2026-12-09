// Prova completa nel browser, contro il server locale vero (non simulato) e un finto servizio Anthropic.
// Richiede Playwright:  npm i -D playwright  (oppure un Playwright già installato).  Uso: node test-e2e/e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const run = async (...a) => (await promisify(execFile)(...a)).stdout;
import { fileURLToPath } from 'node:url';
import { startServer } from '../scripts/dev-server.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH || 'playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PDFLIB = process.env.PDFLIB_FILE ? fs.readFileSync(process.env.PDFLIB_FILE, 'utf8') : null;
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'agenda-e2e-'));
const results = [];
const check = (name, ok, extra) => { results.push(!!ok); console.log((ok ? 'PASS ' : 'FAIL ') + name + (extra ? '  -> ' + extra : '')); };

// finto servizio Anthropic
const anth = { calls: [] };
const mock = http.createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    anth.calls.push({ headers: req.headers, body: JSON.parse(b) });
    const ev = { date: '2026-12-12', time: '18.30', city: 'Como', venue: 'Teatro Sociale', type: 'Convegno', title: 'Il futuro delle Valli', description: 'Convegno sullo sviluppo dei territori.', organizer: 'Provincia di Como', invitation: '', rsvp_by_date: '2026-12-09', registration_by_date: '', link: '', contact: 'segreteria@example.org', warnings: [] };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ content: [{ type: 'text', text: '```json\n' + JSON.stringify(ev) + '\n```' }], stop_reason: 'end_turn' }));
  });
});
await new Promise((r) => mock.listen(0, r));
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agenda-data-'));
const env = { APP_PASSWORD: 'prova-123', SESSION_SECRET: 's'.repeat(40), ANTHROPIC_API_KEY: 'sk-ant-test', ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + mock.address().port, LOGIN_DELAY_MS: 0 };
const server = await startServer({ port: 0, env, dataDir });
const BASE = 'http://127.0.0.1:' + server.address().port;

// locandina di prova: PNG 300x400 generato qui (zlib + CRC), senza dipendenze
function makePng(w, h) {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const cr = Buffer.alloc(4); cr.writeUInt32BE(crc(td)); return Buffer.concat([len, td, cr]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0x66)]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const poster = path.join(OUT, 'locandina-prova.png');
fs.writeFileSync(poster, makePng(300, 400));

const browser = await chromium.launch(process.env.CHROME_CHANNEL === 'none' ? {} : { channel: 'chrome' });
const errors = [];
async function newPage(ctx) {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|fonts\.g|net::ERR/.test(m.text())) errors.push('console: ' + m.text()); });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  if (PDFLIB) await page.route('https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js', (r) => r.fulfill({ contentType: 'application/javascript', body: PDFLIB }));
  await page.clock.setFixedTime(new Date('2026-12-04T09:00:00+01:00'));
  return page;
}
async function doLogin(page, pw) {
  await page.fill('#agenda-pw', pw);
  await page.click('#agenda-login button');
}

try {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, locale: 'it-IT', timezoneId: 'Europe/Rome', acceptDownloads: true });
  const page = await newPage(ctx);
  const resp = await page.goto(BASE + '/');
  check('Intestazione CSP presente sulla pagina', /script-src/.test(resp.headers()['content-security-policy'] || ''));
  await page.waitForSelector('#agenda-login');
  check('Senza accesso compare la schermata della password', true);
  await doLogin(page, 'sbagliata');
  await page.waitForFunction(() => /non corretta/.test(document.querySelector('#agenda-login .err').textContent));
  check('Password errata rifiutata con messaggio', true);
  await doLogin(page, 'prova-123');
  await page.waitForSelector('#agenda-login', { state: 'detached' });
  await page.waitForSelector('#pan .empty');
  check('Accesso riuscito: agenda vuota mostrata', await page.locator('#pan .empty h3').innerText() === 'Nessun appuntamento in programma');

  // caricamento locandina + lettura automatica
  await page.click('#nav a[data-v=carica]');
  await page.setInputFiles('#file-in', poster);
  await page.waitForSelector('.qitem .evform');
  check('Lettura automatica: scheda precompilata (titolo)', await page.inputValue('.qitem [data-k=title]') === 'Il futuro delle Valli');
  check('Orario 18.30 normalizzato', await page.inputValue('.qitem [data-k=time]') === '18:30');
  check('Giorno della settimana calcolato', (await page.locator('.qitem [data-hint=weekday]').innerText()).startsWith('Sabato 12 dicembre 2026'));
  const c = anth.calls[0];
  check('La chiave Anthropic sta solo sul server e l\'immagine è inviata', c && c.headers['x-api-key'] === 'sk-ant-test' && c.body.messages[0].content[0].type === 'image' && /Oggi è 2026-12-04/.test(c.body.messages[0].content[1].text));
  await page.click('.qitem [data-act=q-confirm]');
  await page.waitForSelector('.qitem .pill.ok');
  check('Evento confermato', true);

  // lista programma + locandina servita dal server
  await page.click('#nav a[data-v=programma]');
  await page.waitForSelector('#list-programma table.grid tbody tr');
  check('Evento nella griglia Eventi in programma', /Il futuro delle Valli/.test(await page.locator('#list-programma tbody').innerText()));
  const posterId = await page.evaluate(() => S.events[0].posterId);
  const st = await page.evaluate(async (id) => { const r = await fetch('/_blob/' + id); return [r.status, r.headers.get('content-type')]; }, posterId);
  check('Locandina salvata e servita (/_blob)', st[0] === 200 && st[1] === 'image/png', st.join(' '));

  // persistenza: ricarico
  await page.reload();
  await page.waitForSelector('#nav');
  await page.click('#nav a[data-v=programma]');
  await page.waitForSelector('#list-programma table.grid tbody tr');
  check('Dopo il ricaricamento l\'evento è ancora lì (sessione e dati persistenti)', true);

  // secondo dispositivo: contesto nuovo, nessun cookie
  const ctx2 = await browser.newContext({ viewport: { width: 400, height: 800 }, isMobile: true, locale: 'it-IT', timezoneId: 'Europe/Rome' });
  const p2 = await newPage(ctx2);
  await p2.goto(BASE + '/#programma');
  await p2.waitForSelector('#agenda-login');
  await doLogin(p2, 'prova-123');
  await p2.waitForSelector('#list-programma tbody tr');
  check('Secondo dispositivo (telefono): stessi dati dopo l\'accesso', /Il futuro delle Valli/.test(await p2.locator('#list-programma').innerText()));
  check('Telefono: nessuno scorrimento orizzontale', await p2.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

  // sincronizzazione: modifica sul telefono, appare sul computer entro il ciclo di aggiornamento
  await p2.evaluate(async () => { const e = S.events[0]; await S.db.collection('events').doc(e.id).set(Object.assign({}, e, { id: undefined, title: 'Titolo modificato dal telefono' })); });
  await page.waitForFunction(() => S.events[0] && S.events[0].title === 'Titolo modificato dal telefono', null, { timeout: 15000 });
  check('Sincronizzazione tra dispositivi (aggiornamento automatico)', true);
  await p2.screenshot({ path: path.join(OUT, 'mobile.png') });
  await ctx2.close();

  // importazione dei dati reali con lo script
  const imp = await run('node', [path.join(root, 'scripts/import-data.mjs'), path.join(root, 'dati-esportati')], { env: { ...process.env, APP_URL: BASE, APP_PASSWORD: 'prova-123' } });
  check('Script di importazione: dati reali importati', /Importati 1 eventi e 1 locandine/.test(imp), imp.trim());
  await page.waitForFunction(() => S.events.some((e) => /Virtual Policy Forum/.test(e.title)), null, { timeout: 15000 });
  check('Evento reale importato visibile senza ricaricare', true);
  check('Locandina reale importata con lo stesso id', await page.evaluate(async () => { const r = await fetch('/_blob/dc35c75b7c5be74c58811b90fe9e7439'); return r.status === 200 && (await r.arrayBuffer()).byteLength === 153728; }));

  // esportazione dati con lo script (andata e ritorno)
  const exp = path.join(OUT, 'export');
  await run('node', [path.join(root, 'scripts/export-data.mjs'), exp], { env: { ...process.env, APP_URL: BASE, APP_PASSWORD: 'prova-123' } });
  const dump = JSON.parse(fs.readFileSync(path.join(exp, 'dati.json'), 'utf8'));
  check('Script di esportazione: eventi e locandine scaricati', dump.events.length === 2 && fs.existsSync(path.join(exp, 'locandine', 'dc35c75b7c5be74c58811b90fe9e7439.jpg')));

  // esportazione Word e PDF
  await page.click('#nav a[data-v=esporta]');
  await page.waitForSelector('#btn-docx');
  const btnW = page.locator('#btn-docx');
  const dlW = page.waitForEvent('download');
  await btnW.click();
  const dw = await dlW; const pw_ = path.join(OUT, dw.suggestedFilename()); await dw.saveAs(pw_);
  const hw = fs.readFileSync(pw_).subarray(0, 2).toString();
  check('Download Word: file .docx valido (PK)', /\.docx$/.test(dw.suggestedFilename()) && hw === 'PK', dw.suggestedFilename());
  if (PDFLIB) {
    const btnP = page.locator('#btn-pdf');
    const dlP = page.waitForEvent('download');
    await btnP.click();
    const dp = await dlP; const pp = path.join(OUT, dp.suggestedFilename()); await dp.saveAs(pp);
    check('Download PDF: file .pdf valido', /\.pdf$/.test(dp.suggestedFilename()) && fs.readFileSync(pp).subarray(0, 4).toString() === '%PDF', dp.suggestedFilename());
  } else console.log('SKIP PDF (imposta PDFLIB_FILE)');

  // avviso con la causa quando il server fallisce
  await page.route('**/api/db/list**', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'server_error', message: 'Errore interno del server: prova' } }) }));
  await page.waitForSelector('[role=alert]:not([hidden])', { timeout: 15000 }).catch(async (e) => { console.log('DBG', await page.evaluate(() => JSON.stringify({ h: document.hidden, alerts: [...document.querySelectorAll('[role=alert]')].map((x) => x.outerHTML.slice(0, 150)) }))); throw e; });
  check('Errore del server: avviso con la causa tecnica a schermo', /Errore interno del server: prova/.test(await page.locator('[role=alert]').first().innerText()));
  await page.unroute('**/api/db/list**');
  await page.waitForFunction(() => [...document.querySelectorAll('[role=alert]')].every((e) => e.hidden), null, { timeout: 15000 });
  check('Avviso rimosso quando il server torna a rispondere', true);

  // uscita
  await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Esci').click());
  await page.waitForSelector('#agenda-login');
  check('Esci: sessione chiusa, torna la password', true);
  const after = await page.evaluate(async () => (await fetch('/api/db/list?path=events')).status);
  check('Dopo l\'uscita le API rispondono 401', after === 401);
  check('Nessun errore di script o di CSP in console', errors.length === 0, errors.slice(0, 3).join(' | '));
} catch (e) {
  console.error('ERRORE NEL TEST:', e);
  results.push(false);
} finally {
  await browser.close(); server.close(); mock.close();
}
const failed = results.filter((x) => !x).length;
console.log(`\nTOTALE: ${results.length} controlli, ${failed} falliti. File di prova: ${OUT}`);
process.exit(failed ? 1 : 0);
