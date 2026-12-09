// Logica del server di Agenda Istituzionale, indipendente dalla piattaforma.
// Riceve una Request standard e restituisce una Response standard, quindi gira
// identica su Netlify Functions, nel server locale (scripts/dev-server.mjs) e nei test.
//
// Dipendenze iniettate (vedi createApp):
//   db      archivio dei documenti   { get(key,{type}), setJSON(key,obj), delete(key), list({prefix}) }
//   assets  archivio dei file        { set(key,buf,{metadata}), getWithMetadata(key,{type}), delete(key), list({prefix}) }
// Entrambi hanno la stessa interfaccia di uno store di @netlify/blobs.

import { createHmac, createHash, timingSafeEqual, randomBytes } from 'node:crypto';

const MAX_ASSET_BYTES = Math.floor(5.5 * 1024 * 1024); // le Netlify Functions accettano al massimo 6 MB per richiesta
const MAX_DOC_BYTES = 256 * 1024;
const MAX_DOCS = 5000;
const SESSION_DAYS = 30;
const ASSET_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const SEGMENT = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;
const ASSET_ID = /^[0-9a-f]{32}$/;
const BACKUP_DOC_ID = /^[A-Za-z0-9_\-.~:@+]{1,200}$/;


const json = (status, body, headers) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...(headers || {}) },
  });
const fail = (status, code, message) => json(status, { error: { code, message } });
const sha = (s) => createHash('sha256').update(s).digest();
const safeEqual = (a, b) => timingSafeEqual(sha(String(a)), sha(String(b)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function parsePath(p) {
  if (typeof p !== 'string' || !p || p.length > 1000) return null;
  const segs = p.split('/');
  if (segs.length > 16) return null;
  for (const s of segs) if (!SEGMENT.test(s) || s === '.' || s === '..') return null;
  return segs;
}

function sniff(type, buf) {
  const b = new Uint8Array(buf.slice(0, 16));
  const starts = (...sig) => sig.every((v, i) => b[i] === v);
  if (type === 'image/png') return starts(0x89, 0x50, 0x4e, 0x47);
  if (type === 'image/jpeg') return starts(0xff, 0xd8, 0xff);
  if (type === 'application/pdf') return starts(0x25, 0x50, 0x44, 0x46);
  if (type === 'image/webp') return starts(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
  return false;
}

export function createApp({ db, assets, env = {}, fetchImpl = globalThis.fetch, now = () => Date.now() }) {
  // Tentativi di accesso falliti, per indirizzo (per istanza del server: limite di cortesia, non una garanzia).
  const failures = new Map();
  const secret = () => env.SESSION_SECRET || sha('agenda-session:' + (env.APP_PASSWORD || '')).toString('hex');
  const sign = (payload) => createHmac('sha256', secret()).update(payload).digest('base64url');

  function makeToken() {
    const payload = Buffer.from(JSON.stringify({ exp: Math.floor(now() / 1000) + SESSION_DAYS * 86400, n: randomBytes(6).toString('hex') })).toString('base64url');
    return payload + '.' + sign(payload);
  }
  function validToken(token) {
    if (!token || !token.includes('.')) return false;
    const [payload, sig] = token.split('.');
    const good = sign(payload);
    if (!sig || sig.length !== good.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return false;
    try {
      return JSON.parse(Buffer.from(payload, 'base64url').toString()).exp * 1000 > now();
    } catch {
      return false;
    }
  }
  function cookieOf(req, name) {
    const raw = req.headers.get('cookie') || '';
    for (const part of raw.split(';')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
    }
    return '';
  }
  const authed = (req) => !!env.APP_PASSWORD && validToken(cookieOf(req, 'agenda_session'));
  const secure = (req) => new URL(req.url).protocol === 'https:' || req.headers.get('x-forwarded-proto') === 'https';
  const sessionCookie = (req, value, maxAge) =>
    `agenda_session=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure(req) ? '; Secure' : ''}`;
  const clientIp = (req) =>
    req.headers.get('x-nf-client-connection-ip') || (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'local';

  /* ---------- accesso ---------- */
  async function login(req) {
    if (req.headers.get('x-agenda') !== '1') return fail(403, 'csrf', 'Richiesta non valida.');
    if (!env.APP_PASSWORD) return fail(500, 'not_configured', 'La variabile APP_PASSWORD non è configurata sul server.');
    const ip = clientIp(req);
    let f = failures.get(ip);
    if (f && now() - f.first >= 15 * 60 * 1000) { failures.delete(ip); f = null; }
    if (f && f.count >= 5) return fail(429, 'too_many', 'Troppi tentativi. Riprova tra qualche minuto.');
    let body;
    try { body = await req.json(); } catch { return fail(400, 'bad_request', 'Richiesta non valida.'); }
    if (!body || typeof body.password !== 'string' || !safeEqual(body.password, env.APP_PASSWORD)) {
      failures.set(ip, { count: (f ? f.count : 0) + 1, first: f ? f.first : now() });
      await sleep(env.LOGIN_DELAY_MS != null ? Number(env.LOGIN_DELAY_MS) : 400);
      return fail(401, 'bad_password', 'Password non corretta.');
    }
    failures.delete(ip);
    return json(200, { ok: true }, { 'set-cookie': sessionCookie(req, makeToken(), SESSION_DAYS * 86400) });
  }
  const logout = (req) => json(200, { ok: true }, { 'set-cookie': sessionCookie(req, '', 0) });

  /* ---------- archivio dei documenti ---------- */
  async function listCollection(segs) {
    const prefix = 'db/' + segs.join('/') + '/';
    const { blobs } = await db.list({ prefix });
    const ids = blobs.map((b) => b.key.slice(prefix.length)).filter((id) => id && !id.includes('/')).slice(0, MAX_DOCS);
    const docs = [];
    for (let i = 0; i < ids.length; i += 20) {
      const got = await Promise.all(ids.slice(i, i + 20).map(async (id) => ({ id, data: await db.get(prefix + id, { type: 'json' }) })));
      for (const g of got) if (g.data && typeof g.data === 'object') docs.push(g);
    }
    return docs.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  async function writeDoc(segs, data) {
    await db.setJSON('db/' + segs.join('/'), data);
  }
  async function dbRoute(req, url) {
    const segs = parsePath(url.searchParams.get('path'));
    if (!segs) return fail(400, 'invalid_argument', 'Percorso non valido.');
    const isDoc = segs.length % 2 === 0;
    if (url.pathname === '/api/db/list') {
      if (req.method !== 'GET' || isDoc) return fail(400, 'invalid_argument', 'Percorso di raccolta non valido.');
      return json(200, { docs: await listCollection(segs) });
    }
    if (!isDoc) return fail(400, 'invalid_argument', 'Percorso di documento non valido.');
    if (req.method === 'GET') {
      const data = await db.get('db/' + segs.join('/'), { type: 'json' });
      return json(200, data ? { exists: true, data } : { exists: false });
    }
    if (req.method === 'PUT') {
      const text = await req.text();
      if (text.length > MAX_DOC_BYTES) return fail(413, 'quota_exceeded', 'Documento troppo grande.');
      let data;
      try { data = JSON.parse(text); } catch { return fail(400, 'invalid_argument', 'Corpo non valido.'); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) return fail(400, 'invalid_argument', 'Il documento deve essere un oggetto.');
      await writeDoc(segs, data);
      return json(200, { ok: true });
    }
    if (req.method === 'DELETE') {
      await db.delete('db/' + segs.join('/'));
      return json(200, { ok: true });
    }
    return fail(405, 'method', 'Metodo non consentito.');
  }

  /* ---------- locandine (file) ---------- */
  async function uploadAsset(req) {
    const type = (req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ASSET_TYPES.has(type)) return fail(415, 'unsupported_type', 'Formato non supportato: usa JPG, PNG, WebP o PDF.');
    const buf = await req.arrayBuffer();
    if (buf.byteLength === 0) return fail(400, 'invalid_request', 'File vuoto.');
    if (buf.byteLength > MAX_ASSET_BYTES) return fail(413, 'too_large', 'Il file supera la dimensione massima consentita (5 MB circa).');
    if (!sniff(type, buf)) return fail(415, 'unsupported_type', 'Il contenuto del file non corrisponde al formato dichiarato.');
    let id = req.headers.get('x-asset-id');
    if (id) { if (!ASSET_ID.test(id)) return fail(400, 'invalid_request', 'Identificativo non valido.'); }
    else id = randomBytes(16).toString('hex');
    await assets.set(id, buf, { metadata: { contentType: type, size: buf.byteLength, createdAt: new Date(now()).toISOString() } });
    return json(200, { id, url: '/_blob/' + id, sizeBytes: buf.byteLength, contentType: type });
  }
  async function getAsset(id) {
    if (!ASSET_ID.test(id)) return fail(404, 'not_found', 'File non trovato.');
    const r = await assets.getWithMetadata(id, { type: 'arrayBuffer' });
    if (!r) return fail(404, 'not_found', 'File non trovato.');
    const type = r.metadata && ASSET_TYPES.has(r.metadata.contentType) ? r.metadata.contentType : 'application/octet-stream';
    return new Response(r.data, {
      status: 200,
      headers: { 'content-type': type, 'cache-control': 'private, max-age=31536000, immutable', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline' },
    });
  }

  /* ---------- lettura automatica (Anthropic) ---------- */
  async function sample(req) {
    if (!env.ANTHROPIC_API_KEY) return fail(503, 'not_configured', 'La lettura automatica non è configurata: manca la variabile ANTHROPIC_API_KEY sul server. Puoi compilare le schede a mano.');
    let body;
    try { body = await req.json(); } catch { return fail(400, 'invalid_request', 'Richiesta non valida.'); }
    const prompt = body && body.prompt;
    const images = Array.isArray(body && body.images) ? body.images : [];
    if (typeof prompt !== 'string' || !prompt || prompt.length > 250000) return fail(400, 'invalid_request', 'Testo della richiesta non valido.');
    if (images.length > 3) return fail(400, 'invalid_request', 'Troppe immagini.');
    let total = 0;
    for (const i of images) {
      if (!i || !IMAGE_TYPES.has(i.mediaType) || typeof i.data !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(i.data)) return fail(400, 'invalid_request', 'Immagine non valida.');
      total += i.data.length;
    }
    if (total > 5.2e6) return fail(413, 'too_large', 'Le immagini sono troppo pesanti.');
    const content = [
      ...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })),
      { type: 'text', text: prompt },
    ];
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), Number(env.SAMPLE_TIMEOUT_MS) || 24000);
    let res;
    try {
      res = await fetchImpl((env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com') + '/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: env.ANTHROPIC_MODEL || 'claude-sonnet-5-5', max_tokens: 3000, messages: [{ role: 'user', content }] }),
        signal: ctl.signal,
      });
    } catch (e) {
      clearTimeout(timer);
      return e && e.name === 'AbortError'
        ? fail(504, 'upstream_error', 'La lettura ha impiegato troppo tempo.')
        : fail(502, 'upstream_error', 'Servizio di lettura non raggiungibile.');
    }
    clearTimeout(timer);
    if (res.status === 401 || res.status === 403) return fail(502, 'bad_key', 'La chiave ANTHROPIC_API_KEY non è valida o non ha i permessi necessari.');
    if (res.status === 429) return fail(429, 'rate_limited', 'Limite di richieste raggiunto.');
    if (!res.ok) return fail(502, 'upstream_error', 'Il servizio di lettura ha risposto con un errore (' + res.status + ').');
    let data;
    try { data = await res.json(); } catch { return fail(502, 'upstream_error', 'Risposta del servizio di lettura non valida.'); }
    const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    if (!text.trim()) return fail(502, 'empty_completion', 'La lettura non ha prodotto risultati.');
    return json(200, { text, truncated: data.stop_reason === 'max_tokens' });
  }

  /* ---------- copia di sicurezza ---------- */
  async function backupGet() {
    const events = await listCollection(['events']);
    const settings = await db.get('db/settings/main', { type: 'json' });
    return json(200, { version: 1, exportedAt: new Date(now()).toISOString(), events, settings: settings || null });
  }
  async function backupPost(req) {
    let body;
    try { body = await req.json(); } catch { return fail(400, 'invalid_request', 'Richiesta non valida.'); }
    const events = Array.isArray(body && body.events) ? body.events : [];
    for (const e of events) {
      if (!e || !BACKUP_DOC_ID.test(String(e.id)) || !e.data || typeof e.data !== 'object' || Array.isArray(e.data)) return fail(400, 'invalid_request', 'Evento non valido nel file di importazione.');
    }
    for (const e of events) await writeDoc(['events', String(e.id)], e.data);
    let written = events.length;
    if (body && body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)) { await writeDoc(['settings', 'main'], body.settings); written++; }
    return json(200, { written });
  }

  /* ---------- diagnosi ---------- */
  async function health() {
    const checks = {};
    const probe = async (name, store, write, read) => {
      const key = '_health/' + randomBytes(4).toString('hex');
      try {
        await write(store, key);
        const back = await read(store, key);
        await store.delete(key);
        checks[name] = back ? 'ok' : 'scrittura riuscita ma lettura vuota';
      } catch (e) {
        checks[name] = 'ERRORE: ' + String((e && e.message) || e).slice(0, 300);
      }
    };
    await probe('archivio_dati', db, (s, k) => s.setJSON(k, { t: 1 }), (s, k) => s.get(k, { type: 'json' }));
    await probe('archivio_locandine', assets, (s, k) => s.set(k, new Uint8Array([1, 2, 3]).buffer, { metadata: { contentType: 'image/png' } }), (s, k) => s.getWithMetadata(k, { type: 'arrayBuffer' }));
    try { await db.list({ prefix: 'db/events/' }); checks.elenco_eventi = 'ok'; } catch (e) { checks.elenco_eventi = 'ERRORE: ' + String((e && e.message) || e).slice(0, 300); }
    checks.password = env.APP_PASSWORD ? 'ok' : 'MANCA APP_PASSWORD';
    checks.session_secret = env.SESSION_SECRET ? 'ok' : 'non impostata (consigliata)';
    checks.lettura_automatica = env.ANTHROPIC_API_KEY ? 'chiave presente' : 'spenta: manca ANTHROPIC_API_KEY';
    return json(200, { ok: Object.values(checks).every((v) => !/^ERRORE|^MANCA|vuota/.test(v)), checks });
  }

  /* ---------- instradamento ---------- */
  async function route(req) {
    const url = new URL(req.url);
    const p = url.pathname;
    const m = req.method;
    if (p === '/api/login' && m === 'POST') return login(req);
    if (p === '/api/logout' && m === 'POST') return logout(req);
    if (!authed(req)) return fail(401, 'unauthorized', 'Accesso richiesto.');
    if (p === '/api/session' && m === 'GET') return json(200, { authenticated: true });
    if (m !== 'GET' && m !== 'HEAD' && req.headers.get('x-agenda') !== '1') return fail(403, 'csrf', 'Richiesta non valida.');
    if (p.startsWith('/api/db/')) return dbRoute(req, url);
    if (p === '/api/assets' && m === 'POST') return uploadAsset(req);
    if (p === '/api/assets' && m === 'GET') {
      const { blobs } = await assets.list({});
      return json(200, { assets: blobs.map((b) => ({ id: b.key })) });
    }
    let mm = p.match(/^\/api\/assets\/([0-9a-f]{32})$/);
    if (mm && m === 'DELETE') { await assets.delete(mm[1]); return json(200, { deleted: true }); }
    mm = p.match(/^\/(?:_blob|api\/blob)\/([^/]+)$/);
    if (mm && m === 'GET') return getAsset(mm[1]);
    if (p === '/api/health' && m === 'GET') return health();
    if (p === '/api/sample' && m === 'POST') return sample(req);
    if (p === '/api/backup' && m === 'GET') return backupGet();
    if (p === '/api/backup' && m === 'POST') return backupPost(req);
    return fail(404, 'not_found', 'Risorsa non trovata.');
  }

  return {
    async handle(req) {
      try {
        return await route(req);
      } catch (e) {
        console.error('Errore interno:', req.method, new URL(req.url).pathname, e);
        // Il chiamante è già autenticato (o la richiesta non è arrivata fin qui): il dettaglio serve a capire la causa.
        const detail = String((e && e.message) || e).slice(0, 300);
        return json(500, { error: { code: 'server_error', message: 'Errore interno del server: ' + detail } });
      }
    },
  };
}
