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
