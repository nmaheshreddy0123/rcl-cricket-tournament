const fs = require('node:fs');
const path = require('node:path');

function parseEnvFile(content) {
  const values = {};
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const normalized = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
    const eqIndex = normalized.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = normalized.slice(0, eqIndex).trim();
    let value = normalized.slice(eqIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }

    values[key] = value;
  }

  return values;
}

function readEnvExample(rootDir) {
  const envExamplePath = path.join(rootDir, '.env.example');
  if (!fs.existsSync(envExamplePath)) {
    return {};
  }
  return parseEnvFile(fs.readFileSync(envExamplePath, 'utf8'));
}

function readAppletConfig(rootDir) {
  const appletConfigPath = path.join(rootDir, 'firebase-applet-config.json');
  if (!fs.existsSync(appletConfigPath)) {
    return {};
  }
  try {
    return JSON.parse(fs.readFileSync(appletConfigPath, 'utf8'));
  } catch {
    return {};
  }
}

function loadFirebaseConfig(rootDir) {
  const envValues = readEnvExample(rootDir);
  const appletConfig = readAppletConfig(rootDir);

  const pick = (envKey, appletKey) =>
    (envValues[envKey] || appletConfig[appletKey] || '').trim();

  const projectId = pick('FIREBASE_PROJECT_ID', 'projectId');
  const config = {
    apiKey: pick('FIREBASE_API_KEY', 'apiKey'),
    authDomain: pick('FIREBASE_AUTH_DOMAIN', 'authDomain'),
    projectId,
    storageBucket: pick('FIREBASE_STORAGE_BUCKET', 'storageBucket'),
    appId: pick('FIREBASE_APP_ID', 'appId'),
  };

  const missingFields = Object.entries(config)
    .filter(([, value]) => !value)
    .map(([key]) => key);
  if (missingFields.length > 0) {
    throw new Error(`Missing required Firebase configuration fields: ${missingFields.join(', ')}`);
  }

  const sameProject = !appletConfig.projectId || appletConfig.projectId === config.projectId;

  const firestoreDatabaseId = (
    envValues.FIREBASE_FIRESTORE_DATABASE_ID ||
    (sameProject ? appletConfig.firestoreDatabaseId : '') ||
    ''
  ).trim();
  if (firestoreDatabaseId) {
    config.firestoreDatabaseId = firestoreDatabaseId;
  }

  const messagingSenderId = (
    envValues.FIREBASE_MESSAGING_SENDER_ID ||
    (sameProject ? appletConfig.messagingSenderId : '') ||
    ''
  ).trim();
  if (messagingSenderId) {
    config.messagingSenderId = messagingSenderId;
  }

  const measurementId = (
    envValues.FIREBASE_MEASUREMENT_ID ||
    (sameProject ? appletConfig.measurementId : '') ||
    ''
  ).trim();
  if (measurementId) {
    config.measurementId = measurementId;
  }

  return config;
}

module.exports = {
  parseEnvFile,
  loadFirebaseConfig,
};
