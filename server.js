const express = require('express');
const fs = require('node:fs');
const path = require('path');
const { loadFirebaseConfig } = require('./firebase-config-loader');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const CANONICAL_ORIGIN = 'https://rcl-cricket-tournament.ai.studio';

app.use((_req, res, next) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  next();
});

app.get('/firebase-config.json', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const firebaseConfig = loadFirebaseConfig(__dirname);
    res.json(firebaseConfig);
  } catch (error) {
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
    maxAge: '1d',
    setHeaders: (res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
    },
  })
);

function sendHtmlWithResolvedMeta(req, res) {
  let html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const forwardedHost = (req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  const isLocalOrPreview =
    !forwardedHost ||
    /^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?$/i.test(forwardedHost) ||
    /^ais-(dev|pre)-/i.test(forwardedHost);

  if (!isLocalOrPreview) {
    const resolvedOrigin = `https://${forwardedHost}`;
    if (resolvedOrigin !== CANONICAL_ORIGIN) {
      const headEnd = html.indexOf('</head>');
      if (headEnd !== -1) {
        const updatedHead = html.slice(0, headEnd).replaceAll(CANONICAL_ORIGIN, resolvedOrigin);
        html = updatedHead + html.slice(headEnd);
      }
    }
  }

  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(html);
}

app.get('/', sendHtmlWithResolvedMeta);
app.get('/index.html', sendHtmlWithResolvedMeta);

app.use(express.static(__dirname, { index: false, dotfiles: 'ignore' }));

app.use(sendHtmlWithResolvedMeta);

app.listen(PORT, HOST, () => {
  console.log(`RCL 2027 server running at http://${HOST}:${PORT}`);
});
