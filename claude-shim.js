/* Agenda Istituzionale — livello di compatibilità.
 *
 * L'applicazione è nata come artefatto di Claude e usa cinque "capacità" di Claude tramite
 * window.claude.use('db' | 'assets' | 'sample' | 'downloads' | 'user').
 * Questo file implementa le stesse cinque interfacce sul tuo server (Netlify Functions + Netlify Blobs),
 * così il codice dell'agenda in index.html resta identico a quello dell'artefatto.
 *
 *   db         -> /api/db/*        documenti JSON (eventi, impostazioni), aggiornati ogni 5 secondi
 *   assets     -> /api/assets      locandine (JPG, PNG, WebP, PDF)  e  /_blob/<id>
 *   sample     -> /api/sample      lettura automatica delle locandine (API Anthropic, chiave sul server)
 *   downloads  -> download diretto del browser (Word e PDF)
 *   user       -> sempre "può modificare": l'accesso è protetto dalla password
 */
(function () {
  'use strict';

  var POLL_MS = 5000;
  var MAX_IMG_SIDE = 1800;

  /* ---------- richieste ---------- */
  var loginPromise = null;

  function apiError(res, body) {
    var e = (body && body.error) || {};
    var err = new Error(e.message || 'Errore ' + res.status);
    err.status = res.status;
    err.code = e.code || 'error';
    return err;
  }

  async function raw(method, url, opts) {
    opts = opts || {};
    var headers = Object.assign({ 'x-agenda': '1' }, opts.headers || {});
    var res;
    try {
      res = await fetch(url, { method: method, headers: headers, body: opts.body, signal: opts.signal, credentials: 'same-origin', cache: 'no-store' });
    } catch (e) {
      if (e && e.name === 'AbortError') { var c = new Error('Annullato'); c.code = 'cancelled'; throw c; }
      var n = new Error('Server non raggiungibile'); n.code = 'unavailable'; throw n;
    }
    return res;
  }

  async function call(method, url, opts) {
    var res;
    try {
      res = await raw(method, url, opts);
      if (res.status === 401) {
        await requireLogin();
        res = await raw(method, url, opts);
      }
    } catch (e) {
      if (e.code !== 'cancelled') diag('Il server non risponde (' + method + ' ' + url.split('?')[0] + ').', method === 'GET', url);
      throw e;
    }
    var body = null;
    try { body = await res.json(); } catch (e) { /* risposta vuota */ }
    if (!res.ok) {
      var err = apiError(res, body);
      // Un 4xx atteso (es. file troppo grande) lo spiega già l'app; un errore del server lo mostro con la causa.
      if (res.status >= 500 || res.status === 404 && method !== 'GET') diag(err.message + ' [HTTP ' + res.status + ', ' + method + ' ' + url.split('?')[0] + ']', method === 'GET', url);
      throw err;
    }
    if (method === 'GET' && diagSource === url) diagClear();
    return body;
  }

  /* ---------- avviso con la causa tecnica ---------- */
  var diagEl = null, diagTimer = null, diagSource = '';
  function diag(text, sticky, source) {
    if (!document.body) return;
    diagSource = sticky ? source || '' : '';
    if (!diagEl) {
      diagEl = document.createElement('div');
      diagEl.setAttribute('role', 'alert');
      diagEl.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99998;padding:10px max(14px,env(safe-area-inset-right,0px)) calc(10px + env(safe-area-inset-bottom,0px)) max(14px,env(safe-area-inset-left,0px));background:#A33A2B;color:#fff;font:14px/1.4 system-ui,sans-serif';
      document.body.appendChild(diagEl);
    }
    diagEl.textContent = 'Problema con l’archivio: ' + text + ' Dettagli: apri /api/health in una nuova scheda.';
    diagEl.hidden = false;
    clearTimeout(diagTimer);
    if (!sticky) diagTimer = setTimeout(diagClear, 12000);
  }
  function diagClear() { if (diagEl) diagEl.hidden = true; }

  /* ---------- schermata di accesso ---------- */
  function requireLogin() {
    if (loginPromise) return loginPromise;
    loginPromise = new Promise(function (resolve) {
      var wrap = document.createElement('div');
      wrap.id = 'agenda-login';
      wrap.setAttribute('role', 'dialog');
      wrap.setAttribute('aria-modal', 'true');
      wrap.innerHTML =
        '<style>' +
        '#agenda-login{position:fixed;inset:0;z-index:99999;display:flex;align-items:center;justify-content:center;padding:16px;background:#142A47;font-family:"Source Sans 3",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}' +
        '#agenda-login form{background:#fff;color:#142238;border-radius:10px;padding:28px;width:100%;max-width:380px;box-shadow:0 10px 40px rgba(0,0,0,.35)}' +
        '#agenda-login h1{margin:0 0 4px;font:600 24px "Source Serif 4",Georgia,serif}' +
        '#agenda-login p{margin:0 0 18px;color:#566880;font-size:15px}' +
        '#agenda-login label{display:block;font-weight:600;font-size:14px;margin-bottom:6px}' +
        '#agenda-login input{width:100%;box-sizing:border-box;padding:11px 12px;font-size:16px;border:1px solid #AEBBCE;border-radius:6px}' +
        '#agenda-login button{margin-top:14px;width:100%;padding:12px;font-size:16px;font-weight:600;color:#fff;background:#234A7A;border:0;border-radius:6px;cursor:pointer}' +
        '#agenda-login button[disabled]{opacity:.6;cursor:wait}' +
        '#agenda-login .err{min-height:20px;margin-top:10px;color:#A33A2B;font-size:14px}' +
        '</style>' +
        '<form>' +
        '<h1>Agenda Istituzionale</h1>' +
        '<p>Accesso riservato. Inserisci la password.</p>' +
        '<label for="agenda-pw">Password</label>' +
        '<input id="agenda-pw" type="password" autocomplete="current-password" required>' +
        '<button type="submit">Entra</button>' +
        '<div class="err" role="alert"></div>' +
        '</form>';
      document.body.appendChild(wrap);
      var form = wrap.querySelector('form');
      var input = wrap.querySelector('input');
      var btn = wrap.querySelector('button');
      var err = wrap.querySelector('.err');
      setTimeout(function () { input.focus(); }, 30);
      form.addEventListener('submit', async function (ev) {
        ev.preventDefault();
        btn.disabled = true;
        err.textContent = '';
        try {
          var res = await raw('POST', '/api/login', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: input.value }) });
          var body = null;
          try { body = await res.json(); } catch (e) { /* vuoto */ }
          if (!res.ok) throw apiError(res, body);
          wrap.remove();
          loginPromise = null;
          resolve();
        } catch (e) {
          err.textContent = e.code === 'unavailable' ? 'Server non raggiungibile. Riprova.' : e.message;
          btn.disabled = false;
          input.select();
        }
      });
    });
    return loginPromise;
  }

  /* ---------- db ---------- */
  function randomId() {
    var a = new Uint8Array(15);
    crypto.getRandomValues(a);
    var s = '';
    for (var i = 0; i < a.length; i++) s += (a[i] % 36).toString(36);
    return s + Date.now().toString(36).slice(-5);
  }

  var watchers = new Set();
  var timer = null;

  function startPolling() {
    if (timer) return;
    timer = setInterval(function () { if (!document.hidden) pollAll(); }, POLL_MS);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) pollAll(); });
    window.addEventListener('online', pollAll);
    window.addEventListener('focus', pollAll);
  }
  function pollAll() { watchers.forEach(function (w) { w.poll(); }); }

  function watch(fetcher, shape, onNext, onError) {
    var last = null, stopped = false, busy = false, failed = 0;
    var w = {
      poll: async function () {
        if (stopped || busy) return;
        busy = true;
        try {
          var data = await fetcher();
          failed = 0;
          var sig = JSON.stringify(data);
          if (sig !== last) { last = sig; onNext(shape(data)); }
        } catch (e) {
          failed++;
          if (failed >= 3 && onError) { onError(e); failed = 0; }
        } finally { busy = false; }
      },
    };
    watchers.add(w);
    startPolling();
    w.poll();
    return function () { stopped = true; watchers.delete(w); };
  }
  function nudge() { setTimeout(pollAll, 150); }

  function docRef(path) {
    var parts = path.split('/');
    var ref = {
      id: parts[parts.length - 1],
      path: path,
      set: async function (data) { await call('PUT', '/api/db/doc?path=' + encodeURIComponent(path), { headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }); nudge(); },
      delete: async function () { await call('DELETE', '/api/db/doc?path=' + encodeURIComponent(path)); nudge(); },
      get: async function () { var r = await call('GET', '/api/db/doc?path=' + encodeURIComponent(path)); return docSnap(ref.id, r); },
      onSnapshot: function (next, error) {
        return watch(function () { return call('GET', '/api/db/doc?path=' + encodeURIComponent(path)); }, function (r) { return docSnap(ref.id, r); }, next, error);
      },
    };
    return ref;
  }
  function docSnap(id, r) {
    var exists = !!(r && r.exists);
    return { id: id, exists: exists, data: function () { return exists ? r.data : undefined; }, metadata: { fromCache: false } };
  }
  function collRef(path) {
    function snap(r) {
      var docs = (r.docs || []).map(function (d) { return { id: d.id, exists: true, data: function () { return d.data; } }; });
      return { docs: docs, size: docs.length, empty: docs.length === 0, metadata: { fromCache: false }, forEach: function (f) { docs.forEach(f); } };
    }
    function list() { return call('GET', '/api/db/list?path=' + encodeURIComponent(path)); }
    return {
      path: path,
      doc: function (id) { return docRef(path + '/' + (id || randomId())); },
      get: async function () { return snap(await list()); },
      onSnapshot: function (next, error) { return watch(list, snap, next, error); },
    };
  }
  var db = {
    collection: collRef,
    doc: docRef,
  };

  /* ---------- assets ---------- */
  var assets = {
    upload: async function (blob, opts) {
      var type = (opts && opts.type) || blob.type || 'application/octet-stream';
      try {
        return await call('POST', '/api/assets', { headers: { 'content-type': type }, body: blob });
      } catch (e) {
        if (e.status === 413 || e.code === 'too_large') e.code = 'too_large';
        else if (e.code === 'unavailable' || e.status >= 500) e.code = 'store_unavailable';
        throw e;
      }
    },
    delete: function (id) { return call('DELETE', '/api/assets/' + encodeURIComponent(id)); },
    list: function () { return call('GET', '/api/assets'); },
  };

  /* ---------- sample (lettura automatica) ---------- */
  function toBase64(buf) {
    var bytes = new Uint8Array(buf), chunk = 0x8000, s = '';
    for (var i = 0; i < bytes.length; i += chunk) s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    return btoa(s);
  }
  // Ridimensiona e ricomprime le immagini inviate alla lettura, per restare sotto il limite di 6 MB di Netlify.
  async function prepareImage(blob) {
    try {
      var bmp = await createImageBitmap(blob);
      var scale = Math.min(1, MAX_IMG_SIDE / Math.max(bmp.width, bmp.height));
      if (scale === 1 && blob.size < 1200000 && /^image\/(jpeg|png|webp)$/.test(blob.type)) {
        return { mediaType: blob.type, data: toBase64(await blob.arrayBuffer()) };
      }
      var cv = document.createElement('canvas');
      cv.width = Math.max(1, Math.round(bmp.width * scale));
      cv.height = Math.max(1, Math.round(bmp.height * scale));
      var ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.drawImage(bmp, 0, 0, cv.width, cv.height);
      var out = await new Promise(function (r) { cv.toBlob(r, 'image/jpeg', 0.88); });
      return { mediaType: 'image/jpeg', data: toBase64(await out.arrayBuffer()) };
    } catch (e) {
      var err = new Error('Immagine non leggibile'); err.code = 'image_rejected'; throw err;
    }
  }
  function parseJson(text) {
    var t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    try { return JSON.parse(t); } catch (e) { /* prova a estrarre */ }
    var a = t.indexOf('{'), b = t.lastIndexOf('}');
    if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { /* niente */ } }
    var err = new Error('Risposta non in formato JSON'); err.code = 'invalid_json'; throw err;
  }
  var sample = {
    limits: async function () { return { images: { maxCount: 3 } }; },
    json: async function (prompt, opts) {
      opts = opts || {};
      var images = [];
      for (var i = 0; i < (opts.images || []).length; i++) images.push(await prepareImage(opts.images[i]));
      var r;
      try {
        r = await call('POST', '/api/sample', { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: prompt, images: images }), signal: opts.signal });
      } catch (e) {
        if (e.status === 503 || e.code === 'bad_key') e.code = 'not_granted';
        throw e;
      }
      return parseJson(r.text);
    },
  };

  /* ---------- downloads ---------- */
  var MIME = { docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', pdf: 'application/pdf' };
  var downloads = {
    save: async function (o) {
      var ext = String(o.filename).split('.').pop().toLowerCase();
      var blob = o.data instanceof Blob ? o.data : new Blob([o.data], { type: MIME[ext] || 'application/octet-stream' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = o.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
      return { saved: true };
    },
  };

  /* ---------- user ---------- */
  var user = {
    canEdit: async function () { return true; },
    isOwner: async function () { return true; },
  };

  var caps = { db: db, assets: assets, sample: sample, downloads: downloads, user: user };
  window.claude = { use: function (name) { return Promise.resolve(caps[name] || null); } };

  /* ---------- pulsante Esci ---------- */
  document.addEventListener('DOMContentLoaded', function () {
    var b = document.createElement('button');
    b.type = 'button';
    b.textContent = 'Esci';
    b.setAttribute('aria-label', 'Esci dall’agenda');
    b.style.cssText = 'position:fixed;right:max(10px,env(safe-area-inset-right,0px));bottom:max(10px,env(safe-area-inset-bottom,0px));z-index:900;padding:7px 12px;font:600 13px system-ui,sans-serif;color:#142238;background:#fff;border:1px solid #AEBBCE;border-radius:6px;cursor:pointer;opacity:.85';
    b.addEventListener('click', async function () {
      try { await raw('POST', '/api/logout'); } catch (e) { /* ignora */ }
      location.reload();
    });
    document.body.appendChild(b);
  });
})();
