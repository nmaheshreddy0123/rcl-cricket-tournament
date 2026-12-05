const express = require('express');
const path = require('path');
const { loadFirebaseConfig } = require('./firebase-config-loader');

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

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

app.use(express.static(__dirname, { index: 'index.html', dotfiles: 'ignore' }));

app.use((_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.listen(PORT, HOST, () => {
  console.log(`RCL 2027 server running at http://${HOST}:${PORT}`);
});
