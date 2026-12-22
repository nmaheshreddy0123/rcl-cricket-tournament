const express = require('express');
const fs = require('node:fs');
const path = require('path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { loadFirebaseConfig } = require('./firebase-config-loader');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const CANONICAL_ORIGIN = 'https://rcl-cricket-hub.com';
const INDEX_HTML_PATH = path.join(__dirname, 'index.html');
const TAILWIND_CSS_PATH = path.join(__dirname, 'rcl-tailwind.css');

app.disable('x-powered-by');

app.use((_req, res, next) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  next();
});

function serializeInlineJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function sendCompressedPayload(req, res, entry, contentType, cacheControl) {
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', cacheControl);
  res.setHeader('Vary', 'Accept-Encoding');
  res.setHeader('ETag', entry.etag);

  const ifNoneMatch = req.headers['if-none-match'];
  if (ifNoneMatch && ifNoneMatch === entry.etag) {
    return res.status(304).end();
  }

  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (acceptEncoding.includes('br') && entry.br) {
    res.setHeader('Content-Encoding', 'br');
    res.setHeader('Content-Length', String(entry.br.length));
    return res.status(200).send(entry.br);
  }
  if (acceptEncoding.includes('gzip') && entry.gzip) {
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Length', String(entry.gzip.length));
    return res.status(200).send(entry.gzip);
  }

  res.setHeader('Content-Length', String(entry.raw.length));
  return res.status(200).send(entry.raw);
}

function createCompressedEntry(buffer) {
  const etag = `W/"${crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16)}"`;
  const br = zlib.brotliCompressSync(buffer, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 },
  });
  const gzip = zlib.gzipSync(buffer, { level: 6 });
  return { raw: buffer, br, gzip, etag };
}

let cachedFirebaseConfigEntry = null;
let cachedFirebaseConfigRaw = null;
function getFirebaseConfigCached() {
  if (!cachedFirebaseConfigRaw) {
    const firebaseConfig = loadFirebaseConfig(__dirname);
    const jsonBuffer = Buffer.from(JSON.stringify(firebaseConfig), 'utf8');
    cachedFirebaseConfigRaw = firebaseConfig;
    cachedFirebaseConfigEntry = createCompressedEntry(jsonBuffer);
  }
  return { config: cachedFirebaseConfigRaw, entry: cachedFirebaseConfigEntry };
}

app.get('/firebase-config.json', (req, res) => {
  try {
    const { entry } = getFirebaseConfigCached();
    return sendCompressedPayload(
      req,
      res,
      entry,
      'application/json; charset=utf-8',
      'public, max-age=60, must-revalidate'
    );
  } catch (error) {
    res.set('Cache-Control', 'no-store');
    res.status(500).json({ error: error.message });
  }
});

const liveVisitorClients = new Map();
let liveVisitorPeakCount = 0;

function sanitizeVisitorSid(rawSid) {
  const cleaned = String(rawSid || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  if (cleaned.length >= 6) return cleaned;
  return `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function broadcastLiveVisitors() {
  for (const [sid, entry] of liveVisitorClients.entries()) {
    if (!entry || !entry.res || entry.res.writableEnded || entry.res.destroyed) {
      if (entry?.keepaliveTimer) clearInterval(entry.keepaliveTimer);
      liveVisitorClients.delete(sid);
    }
  }
  const liveCount = liveVisitorClients.size;
  if (liveCount > liveVisitorPeakCount) {
    liveVisitorPeakCount = liveCount;
  }
  const payload = `event: visitors\ndata: ${JSON.stringify({
    liveCount,
    peakCount: liveVisitorPeakCount,
    serverTime: Date.now(),
  })}\n\n`;
  for (const [sid, entry] of liveVisitorClients.entries()) {
    try {
      entry.res.write(payload);
    } catch {
      if (entry.keepaliveTimer) clearInterval(entry.keepaliveTimer);
      liveVisitorClients.delete(sid);
    }
  }
}

app.get('/api/live-visitors/stream', (req, res) => {
  const sid = sanitizeVisitorSid(req.query.sid);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const prev = liveVisitorClients.get(sid);
  if (prev) {
    if (prev.keepaliveTimer) clearInterval(prev.keepaliveTimer);
    try {
      prev.res.end();
    } catch {
      // Ignore already closed stream
    }
  }

  const keepaliveTimer = setInterval(() => {
    if (res.writableEnded || res.destroyed) {
      clearInterval(keepaliveTimer);
      liveVisitorClients.delete(sid);
      broadcastLiveVisitors();
      return;
    }
    try {
      res.write(': keepalive\n\n');
    } catch {
      clearInterval(keepaliveTimer);
      liveVisitorClients.delete(sid);
      broadcastLiveVisitors();
    }
  }, 25000);

  liveVisitorClients.set(sid, { res, keepaliveTimer, connectedAt: Date.now() });
  broadcastLiveVisitors();

  const cleanup = () => {
    const current = liveVisitorClients.get(sid);
    if (current && current.res === res) {
      if (current.keepaliveTimer) clearInterval(current.keepaliveTimer);
      liveVisitorClients.delete(sid);
      broadcastLiveVisitors();
    } else {
      clearInterval(keepaliveTimer);
    }
  };

  req.on('close', cleanup);
  res.on('close', cleanup);
});

app.post('/api/live-visitors/leave', (req, res) => {
  const sid = sanitizeVisitorSid(req.query.sid);
  const current = liveVisitorClients.get(sid);
  if (current) {
    if (current.keepaliveTimer) clearInterval(current.keepaliveTimer);
    liveVisitorClients.delete(sid);
    try {
      current.res.end();
    } catch {
      // Ignore closed stream
    }
    broadcastLiveVisitors();
  }
  res.status(204).end();
});

app.use(
  '/images',
  express.static(path.join(__dirname, 'images'), {
    maxAge: '7d',
    etag: true,
    lastModified: true,
    setHeaders: (res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
    },
  })
);

app.use(
  '/assets',
  express.static(path.join(__dirname, 'public', 'assets'), {
    maxAge: '7d',
    etag: true,
    lastModified: true,
    setHeaders: (res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
    },
  })
);

// Content-hashed virtual assets extracted from index.html + rcl-tailwind.css for zero-latency repeat visits
const htmlResponseCache = new Map();
const virtualAssetCache = new Map();
let cachedHtmlMtimeMs = 0;
let cachedTailwindMtimeMs = 0;
let cachedPreparedHtml = '';
let cachedTailwindFilename = '';
let cachedTailwindEntry = null;
let cachedAppJsFilename = '';

function ensurePreparedAssets() {
  const htmlStat = fs.statSync(INDEX_HTML_PATH);
  const tailwindExists = fs.existsSync(TAILWIND_CSS_PATH);
  const tailwindMtime = tailwindExists ? fs.statSync(TAILWIND_CSS_PATH).mtimeMs : 0;

  if (
    htmlStat.mtimeMs === cachedHtmlMtimeMs &&
    tailwindMtime === cachedTailwindMtimeMs &&
    cachedPreparedHtml
  ) {
    return;
  }

  let html = fs.readFileSync(INDEX_HTML_PATH, 'utf8');
  htmlResponseCache.clear();
  virtualAssetCache.clear();
  cachedTailwindFilename = '';
  cachedTailwindEntry = null;
  cachedAppJsFilename = '';

  if (tailwindExists) {
    const twBuffer = fs.readFileSync(TAILWIND_CSS_PATH);
    const twHash = crypto.createHash('sha256').update(twBuffer).digest('hex').slice(0, 10);
    cachedTailwindFilename = `rcl-tailwind.${twHash}.css`;
    cachedTailwindEntry = createCompressedEntry(twBuffer);
    virtualAssetCache.set(`/${cachedTailwindFilename}`, {
      entry: cachedTailwindEntry,
      contentType: 'text/css; charset=utf-8',
    });
    html = html.replace(/href=["']\.\/rcl-tailwind\.css["']/, `href="./${cachedTailwindFilename}"`);
  }

  const headClose = html.indexOf('</head>');
  if (headClose !== -1) {
    const headHtml = html.slice(0, headClose);
    const styleMatch = headHtml.match(/<style>([\s\S]*?)<\/style>/);
    if (styleMatch) {
      const cssBuffer = Buffer.from(styleMatch[1], 'utf8');
      const cssHash = crypto.createHash('sha256').update(cssBuffer).digest('hex').slice(0, 10);
      const cssFilename = `rcl-styles.${cssHash}.css`;
      virtualAssetCache.set(`/${cssFilename}`, {
        entry: createCompressedEntry(cssBuffer),
        contentType: 'text/css; charset=utf-8',
      });
      html = headHtml.replace(
        styleMatch[0],
        `<link rel="stylesheet" href="./${cssFilename}" />`
      ) + html.slice(headClose);
    }
  }

  const moduleScriptMatch = html.match(/<script\s+type=["']module["']>([\s\S]*?)<\/script>/);
  if (moduleScriptMatch && moduleScriptMatch[1].length > 8192) {
    const jsBuffer = Buffer.from(moduleScriptMatch[1], 'utf8');
    const jsHash = crypto.createHash('sha256').update(jsBuffer).digest('hex').slice(0, 10);
    cachedAppJsFilename = `rcl-app.${jsHash}.js`;
    virtualAssetCache.set(`/${cachedAppJsFilename}`, {
      entry: createCompressedEntry(jsBuffer),
      contentType: 'application/javascript; charset=utf-8',
    });
    html = html.replace(
      moduleScriptMatch[0],
      `<script type="module" src="./${cachedAppJsFilename}"></script>`
    );
  }

  cachedPreparedHtml = html;
  cachedHtmlMtimeMs = htmlStat.mtimeMs;
  cachedTailwindMtimeMs = tailwindMtime;
}

app.get('/rcl-tailwind.css', (req, res, next) => {
  try {
    ensurePreparedAssets();
    if (!cachedTailwindEntry) return next();
    return sendCompressedPayload(
      req,
      res,
      cachedTailwindEntry,
      'text/css; charset=utf-8',
      'public, max-age=300, must-revalidate'
    );
  } catch (error) {
    return next(error);
  }
});

app.get(/^\/rcl-(tailwind|styles|app)\.[a-f0-9]{10}\.(css|js)$/, (req, res, next) => {
  try {
    ensurePreparedAssets();
    const asset = virtualAssetCache.get(req.path);
    if (!asset) return next();
    return sendCompressedPayload(
      req,
      res,
      asset.entry,
      asset.contentType,
      'public, max-age=31536000, immutable'
    );
  } catch (error) {
    return next(error);
  }
});

function getHtmlEntryForOrigin(resolvedOrigin) {
  ensurePreparedAssets();

  const cacheKey = resolvedOrigin || CANONICAL_ORIGIN;
  const cached = htmlResponseCache.get(cacheKey);
  if (cached) return cached;

  let html = cachedPreparedHtml;
  const headEnd = html.indexOf('</head>');
  if (headEnd !== -1) {
    let headChunk = html.slice(0, headEnd);
    if (cacheKey !== CANONICAL_ORIGIN) {
      headChunk = headChunk.replaceAll(CANONICAL_ORIGIN, cacheKey);
    }
    let inlineConfigTag = '';
    try {
      const { config } = getFirebaseConfigCached();
      inlineConfigTag = `<script>window.__RCL_FIREBASE_CONFIG__=${serializeInlineJson(config)};</script>`;
    } catch {
      // Fallback to runtime /firebase-config.json fetch if config is unavailable
    }
    const preloadAppTag = cachedAppJsFilename
      ? `<link rel="modulepreload" href="./${cachedAppJsFilename}" />`
      : '';
    html = headChunk + preloadAppTag + inlineConfigTag + html.slice(headEnd);
  }

  const entry = createCompressedEntry(Buffer.from(html, 'utf8'));
  if (htmlResponseCache.size >= 16) {
    const oldestKey = htmlResponseCache.keys().next().value;
    htmlResponseCache.delete(oldestKey);
  }
  htmlResponseCache.set(cacheKey, entry);
  return entry;
}

function sendHtmlWithResolvedMeta(req, res) {
  const forwardedHost = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  const isLocalOrPreview =
    !forwardedHost ||
    /^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?$/i.test(forwardedHost) ||
    /^ais-(dev|pre)-/i.test(forwardedHost);

  const resolvedOrigin = isLocalOrPreview ? CANONICAL_ORIGIN : `https://${forwardedHost}`;
  const entry = getHtmlEntryForOrigin(resolvedOrigin);

  return sendCompressedPayload(
    req,
    res,
    entry,
    'text/html; charset=utf-8',
    'public, max-age=0, must-revalidate'
  );
}

app.get('/', sendHtmlWithResolvedMeta);
app.get('/index.html', sendHtmlWithResolvedMeta);

app.use(express.static(__dirname, { index: false, dotfiles: 'ignore', maxAge: '1d', etag: true }));

app.use(sendHtmlWithResolvedMeta);

app.listen(PORT, HOST, () => {
  console.log(`RCL 2027 server running at http://${HOST}:${PORT}`);
});
