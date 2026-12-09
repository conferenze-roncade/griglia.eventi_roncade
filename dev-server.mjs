// Server locale: stessa logica di Netlify, dati salvati nella cartella .dev-data
// Uso: copia .env.example in .env, poi  npm run dev  ->  http://localhost:8888
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../netlify/lib/app.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export function loadEnv(file = path.join(root, '.env')) {
  const env = {};
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !line.trim().startsWith('#')) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return { ...env, ...Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(APP_|SESSION_|ANTHROPIC_|SAMPLE_|LOGIN_)/.test(k))) };
}

// Archivio su file con la stessa interfaccia di uno store di @netlify/blobs.
export function fileStore(dir) {
  const enc = (k) => path.join(dir, Buffer.from(k).toString('base64url'));
  fs.mkdirSync(dir, { recursive: true });
  return {
    async get(k, o) {
      const f = enc(k);
      if (!fs.existsSync(f + '.bin')) return null;
      const b = fs.readFileSync(f + '.bin');
      return o && o.type === 'json' ? JSON.parse(b.toString('utf8')) : b.buffer.slice(b.byteOffset, b.byteOffset + b.length);
    },
    async getWithMetadata(k) {
      const f = enc(k);
      if (!fs.existsSync(f + '.bin')) return null;
      const b = fs.readFileSync(f + '.bin');
      const metadata = fs.existsSync(f + '.meta') ? JSON.parse(fs.readFileSync(f + '.meta', 'utf8')) : {};
      return { data: b.buffer.slice(b.byteOffset, b.byteOffset + b.length), metadata };
    },
    async setJSON(k, v) { fs.writeFileSync(enc(k) + '.bin', JSON.stringify(v)); fs.writeFileSync(enc(k) + '.key', k); },
    async set(k, buf, o) {
      fs.writeFileSync(enc(k) + '.bin', Buffer.from(buf));
      fs.writeFileSync(enc(k) + '.key', k);
      fs.writeFileSync(enc(k) + '.meta', JSON.stringify((o && o.metadata) || {}));
    },
    async delete(k) { for (const e of ['.bin', '.meta', '.key']) fs.rmSync(enc(k) + e, { force: true }); },
    async list({ prefix = '' } = {}) {
      const blobs = fs.readdirSync(dir).filter((n) => n.endsWith('.key')).map((n) => fs.readFileSync(path.join(dir, n), 'utf8')).filter((k) => k.startsWith(prefix)).map((key) => ({ key }));
      return { blobs };
    },
  };
}

// Applica in locale le stesse intestazioni di sicurezza definite in netlify.toml (Content-Security-Policy compresa).
const toml = fs.existsSync(path.join(root, 'netlify.toml')) ? fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8') : '';
const CSP = (toml.match(/Content-Security-Policy\s*=\s*"([^"]+)"/) || [])[1];
const SEC = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...(CSP ? { 'content-security-policy': CSP } : {}) };

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.css': 'text/css' };

export function startServer({ port = 8888, env = loadEnv(), dataDir = path.join(root, '.dev-data'), fetchImpl } = {}) {
  const app = createApp({ db: fileStore(path.join(dataDir, 'db')), assets: fileStore(path.join(dataDir, 'assets')), env, fetchImpl });
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host}`);
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/_blob/')) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const body = ['GET', 'HEAD'].includes(req.method) ? undefined : Buffer.concat(chunks);
        const r = await app.handle(new Request(url, { method: req.method, headers: req.headers, body }));
        const h = {};
        r.headers.forEach((v, k) => { h[k] = v; });
        res.writeHead(r.status, h);
        res.end(Buffer.from(await r.arrayBuffer()));
        return;
      }
      let p = url.pathname === '/' ? '/index.html' : url.pathname;
      const file = path.join(root, 'public', path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
      if (!file.startsWith(path.join(root, 'public')) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('Non trovato'); return; }
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', ...SEC });
      res.end(fs.readFileSync(file));
    } catch (e) { console.error(e); res.writeHead(500); res.end('Errore'); }
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const env = loadEnv();
  if (!env.APP_PASSWORD) console.warn('ATTENZIONE: APP_PASSWORD non impostata. Copia .env.example in .env.');
  startServer({ env }).then((s) => console.log('Agenda in ascolto su http://localhost:' + s.address().port));
}
