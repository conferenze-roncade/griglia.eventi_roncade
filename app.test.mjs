import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../netlify/lib/app.mjs';

function memStore() {
  const m = new Map();
  return {
    async get(k, o) { const v = m.get(k); if (!v) return null; return o && o.type === 'json' ? JSON.parse(v.d) : v.d; },
    async getWithMetadata(k) { const v = m.get(k); return v ? { data: v.d, metadata: v.meta } : null; },
    async setJSON(k, v) { m.set(k, { d: JSON.stringify(v) }); },
    async set(k, b, o) { m.set(k, { d: b, meta: o && o.metadata }); },
    async delete(k) { m.delete(k); },
    async list({ prefix = '' } = {}) { return { blobs: [...m.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }; },
  };
}
const ENV = { APP_PASSWORD: 'segreta', SESSION_SECRET: 'x'.repeat(40), ANTHROPIC_API_KEY: 'sk-test', LOGIN_DELAY_MS: 0 };
function setup(extra = {}) {
  let fetchCalls = [];
  const fetchImpl = extra.fetchImpl || (async (url, init) => { fetchCalls.push({ url, init }); return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"ok":1}' }], stop_reason: 'end_turn' }), { status: 200 }); });
  const app = createApp({ db: memStore(), assets: memStore(), env: { ...ENV, ...(extra.env || {}) }, fetchImpl });
  const req = (method, path, { body, headers, cookie } = {}) =>
    app.handle(new Request('https://x.test' + path, { method, headers: { 'x-agenda': '1', ...(cookie ? { cookie } : {}), ...(headers || {}) }, body }));
  return { app, req, fetchCalls };
}
async function login(req, pw = 'segreta') {
  const r = await req('POST', '/api/login', { body: JSON.stringify({ password: pw }), headers: { 'content-type': 'application/json' } });
  return { r, cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
}
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

test('senza accesso tutto è negato', async () => {
  const { req } = setup();
  for (const [m, p] of [['GET', '/api/db/list?path=events'], ['GET', '/api/session'], ['GET', '/_blob/' + 'a'.repeat(32)], ['POST', '/api/sample'], ['GET', '/api/backup']]) {
    assert.equal((await req(m, p)).status, 401, m + ' ' + p);
  }
});
test('password errata rifiutata, corretta accettata con cookie HttpOnly Secure', async () => {
  const { req } = setup();
  assert.equal((await login(req, 'no')).r.status, 401);
  const { r, cookie } = await login(req);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);
  assert.match(r.headers.get('set-cookie'), /Secure/);
  assert.equal((await req('GET', '/api/session', { cookie })).status, 200);
});
test('cookie manomesso o scaduto rifiutato', async () => {
  const { req } = setup();
  const { cookie } = await login(req);
  assert.equal((await req('GET', '/api/session', { cookie: cookie.slice(0, -2) + 'xx' })).status, 401);
  let t = Date.now();
  const s2 = createApp({ db: memStore(), assets: memStore(), env: ENV, now: () => t });
  const r = await s2.handle(new Request('https://x.test/api/login', { method: 'POST', headers: { 'x-agenda': '1' }, body: JSON.stringify({ password: 'segreta' }) }));
  const c = r.headers.get('set-cookie').split(';')[0];
  t += 31 * 86400 * 1000;
  assert.equal((await s2.handle(new Request('https://x.test/api/session', { headers: { cookie: c } }))).status, 401);
});
test('blocco dopo 5 tentativi errati', async () => {
  const { req } = setup();
  for (let i = 0; i < 5; i++) await login(req, 'no');
  assert.equal((await login(req, 'segreta')).r.status, 429);
});
test('senza APP_PASSWORD l\'accesso è impossibile', async () => {
  const { req } = setup({ env: { APP_PASSWORD: '' } });
  assert.equal((await login(req)).r.status, 500);
});
test('richieste di scrittura senza intestazione x-agenda rifiutate (CSRF)', async () => {
  const { req } = setup();
  const { cookie } = await login(req);
  const r = await req('PUT', '/api/db/doc?path=events/a', { cookie, body: '{}', headers: { 'x-agenda': '' } });
  assert.equal(r.status, 403);
});
test('documenti: crea, leggi, elenca, aggiorna, elimina', async () => {
  const { req } = setup();
  const { cookie } = await login(req);
  const put = (id, d) => req('PUT', '/api/db/doc?path=events/' + id, { cookie, body: JSON.stringify(d) });
  assert.equal((await put('b', { title: 'B' })).status, 200);
  assert.equal((await put('a', { title: 'A' })).status, 200);
  const list = await (await req('GET', '/api/db/list?path=events', { cookie })).json();
  assert.deepEqual(list.docs.map((d) => d.id), ['a', 'b']);
  assert.deepEqual(await (await req('GET', '/api/db/doc?path=events/a', { cookie })).json(), { exists: true, data: { title: 'A' } });
  await put('a', { title: 'A2' });
  assert.equal((await (await req('GET', '/api/db/doc?path=events/a', { cookie })).json()).data.title, 'A2');
  await req('DELETE', '/api/db/doc?path=events/a', { cookie });
  assert.equal((await (await req('GET', '/api/db/doc?path=events/a', { cookie })).json()).exists, false);
  const s = await req('PUT', '/api/db/doc?path=settings/main', { cookie, body: '{"title":"T"}' });
  assert.equal(s.status, 200);
  assert.equal((await (await req('GET', '/api/db/list?path=events', { cookie })).json()).docs.length, 1);
});
test('percorsi e corpi non validi rifiutati', async () => {
  const { req } = setup();
  const { cookie } = await login(req);
  assert.equal((await req('PUT', '/api/db/doc?path=events/../x', { cookie, body: '{}' })).status, 400);
  assert.equal((await req('PUT', '/api/db/doc?path=events', { cookie, body: '{}' })).status, 400);
  assert.equal((await req('PUT', '/api/db/doc?path=events/a', { cookie, body: '[1]' })).status, 400);
  assert.equal((await req('PUT', '/api/db/doc?path=events/a', { cookie, body: 'non json' })).status, 400);
  assert.equal((await req('PUT', '/api/db/doc?path=events/a', { cookie, body: JSON.stringify({ x: 'y'.repeat(300000) }) })).status, 413);
});
test('locandine: carica, leggi, elimina, controlli su tipo e dimensione', async () => {
  const { req } = setup();
  const { cookie } = await login(req);
  const up = await req('POST', '/api/assets', { cookie, body: JPEG, headers: { 'content-type': 'image/jpeg' } });
  assert.equal(up.status, 200);
  const { id, url } = await up.json();
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.equal(url, '/_blob/' + id);
  const g = await req('GET', url, { cookie });
  assert.equal(g.status, 200);
  assert.equal(g.headers.get('content-type'), 'image/jpeg');
  assert.deepEqual(new Uint8Array(await g.arrayBuffer()), JPEG);
  assert.equal((await req('POST', '/api/assets', { cookie, body: JPEG, headers: { 'content-type': 'application/pdf' } })).status, 415);
  assert.equal((await req('POST', '/api/assets', { cookie, body: JPEG, headers: { 'content-type': 'text/html' } })).status, 415);
  assert.equal((await req('POST', '/api/assets', { cookie, body: new Uint8Array(6 * 1024 * 1024).fill(0xff), headers: { 'content-type': 'image/jpeg' } })).status, 413);
  assert.equal((await req('DELETE', '/api/assets/' + id, { cookie })).status, 200);
  assert.equal((await req('GET', url, { cookie })).status, 404);
  assert.equal((await req('GET', '/_blob/' + 'f'.repeat(32), { cookie })).status, 404);
});
test('lettura automatica: inoltra a Anthropic con chiave server e immagini', async () => {
  const { req, fetchCalls } = setup();
  const { cookie } = await login(req);
  const r = await req('POST', '/api/sample', { cookie, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'leggi', images: [{ mediaType: 'image/jpeg', data: 'AAAA' }] }) });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).text, '{"ok":1}');
  const c = fetchCalls[0];
  assert.equal(c.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(c.init.headers['x-api-key'], 'sk-test');
  const b = JSON.parse(c.init.body);
  assert.equal(b.model, 'claude-sonnet-5-5');
  assert.equal(b.messages[0].content[0].type, 'image');
  assert.equal(b.messages[0].content[1].text, 'leggi');
});
test('lettura automatica: errori', async () => {
  const mk = (status) => setup({ fetchImpl: async () => new Response('{}', { status }) });
  for (const [st, want] of [[401, 502], [429, 429], [500, 502]]) {
    const { req } = mk(st);
    const { cookie } = await login(req);
    const r = await req('POST', '/api/sample', { cookie, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'x', images: [] }) });
    assert.equal(r.status, want);
  }
  const { req } = setup({ env: { ANTHROPIC_API_KEY: '' } });
  const { cookie } = await login(req);
  const r = await req('POST', '/api/sample', { cookie, body: JSON.stringify({ prompt: 'x' }) });
  assert.equal(r.status, 503);
  const s = setup();
  const l = await login(s.req);
  const bad = await s.req('POST', '/api/sample', { cookie: l.cookie, body: JSON.stringify({ prompt: 'x', images: [{ mediaType: 'text/html', data: 'AA' }] }) });
  assert.equal(bad.status, 400);
});
test('esportazione/importazione: andata e ritorno', async () => {
  const a = setup(), b = setup();
  const ca = (await login(a.req)).cookie, cb = (await login(b.req)).cookie;
  await a.req('PUT', '/api/db/doc?path=events/e1', { cookie: ca, body: JSON.stringify({ title: 'E1', date: '2026-12-07' }) });
  await a.req('PUT', '/api/db/doc?path=settings/main', { cookie: ca, body: JSON.stringify({ title: 'T', subtitle: 'S' }) });
  const dump = await (await a.req('GET', '/api/backup', { cookie: ca })).json();
  assert.equal(dump.events.length, 1);
  assert.equal(dump.settings.title, 'T');
  const imp = await b.req('POST', '/api/backup', { cookie: cb, body: JSON.stringify(dump) });
  assert.equal((await imp.json()).written, 2);
  const list = await (await b.req('GET', '/api/db/list?path=events', { cookie: cb })).json();
  assert.equal(list.docs[0].data.title, 'E1');
  assert.equal((await b.req('POST', '/api/backup', { cookie: cb, body: JSON.stringify({ events: [{ id: '../x', data: {} }] }) })).status, 400);
});
test('importazione di locandina con id fisso', async () => {
  const { req } = setup();
  const { cookie } = await login(req);
  const id = 'dc35c75b7c5be74c58811b90fe9e7439';
  const r = await req('POST', '/api/assets', { cookie, body: JPEG, headers: { 'content-type': 'image/jpeg', 'x-asset-id': id } });
  assert.equal((await r.json()).id, id);
  assert.equal((await req('GET', '/_blob/' + id, { cookie })).status, 200);
  assert.equal((await req('POST', '/api/assets', { cookie, body: JPEG, headers: { 'content-type': 'image/jpeg', 'x-asset-id': '../a' } })).status, 400);
});
test('diagnosi: /api/health segnala archivio funzionante o guasto', async () => {
  const { req } = setup();
  assert.equal((await req('GET', '/api/health')).status, 401);
  const { cookie } = await login(req);
  const h = await (await req('GET', '/api/health', { cookie })).json();
  assert.equal(h.ok, true);
  assert.equal(h.checks.archivio_dati, 'ok');
  assert.equal(h.checks.archivio_locandine, 'ok');
  const broken = { ...memStore(), async list() { throw new Error('Blobs non disponibile'); } };
  const app = createApp({ db: broken, assets: memStore(), env: ENV });
  const c = (await app.handle(new Request('https://x.test/api/login', { method: 'POST', headers: { 'x-agenda': '1' }, body: JSON.stringify({ password: 'segreta' }) }))).headers.get('set-cookie').split(';')[0];
  const h2 = await (await app.handle(new Request('https://x.test/api/health', { headers: { cookie: c } }))).json();
  assert.equal(h2.ok, false);
  assert.match(h2.checks.elenco_eventi, /Blobs non disponibile/);
  const l = await app.handle(new Request('https://x.test/api/db/list?path=events', { headers: { cookie: c } }));
  assert.equal(l.status, 500);
  assert.match((await l.json()).error.message, /Blobs non disponibile/);
});
