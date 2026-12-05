const fs = require('node:fs');
const path = require('node:path');

const REQUIRED_ENV_KEYS = [
  'FIREBASE_API_KEY',
  'FIREBASE_AUTH_DOMAIN',
  'FIREBASE_PROJECT_ID',
  'FIREBASE_STORAGE_BUCKET',
  'FIREBASE_APP_ID',
];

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

function readAppletSupplementalConfig(rootDir) {
  const appletConfigPath = path.join(rootDir, 'firebase-applet-config.json');
  if (!fs.existsSync(appletConfigPath)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(appletConfigPath, 'utf8'));
  } catch {
    return null;
  }
}

function loadFirebaseConfig(rootDir) {
  const envExamplePath = path.join(rootDir, '.env.example');
  if (!fs.existsSync(envExamplePath)) {
    throw new Error('.env.example was not found.');
  }

  const envValues = parseEnvFile(fs.readFileSync(envExamplePath, 'utf8'));
  const missingKeys = REQUIRED_ENV_KEYS.filter((key) => !envValues[key]);
  if (missingKeys.length > 0) {
    throw new Error(`Missing required Firebase values in .env.example: ${missingKeys.join(', ')}`);
  }

  const config = {
    apiKey: envValues.FIREBASE_API_KEY,
    authDomain: envValues.FIREBASE_AUTH_DOMAIN,
    projectId: envValues.FIREBASE_PROJECT_ID,
    storageBucket: envValues.FIREBASE_STORAGE_BUCKET,
    appId: envValues.FIREBASE_APP_ID,
  };

  const appletConfig = readAppletSupplementalConfig(rootDir);
  const sameProject = appletConfig && appletConfig.projectId === config.projectId;

  const firestoreDatabaseId =
    envValues.FIREBASE_FIRESTORE_DATABASE_ID ||
    (sameProject ? appletConfig.firestoreDatabaseId : '');
  if (firestoreDatabaseId) {
    config.firestoreDatabaseId = firestoreDatabaseId;
  }

  const messagingSenderId =
    envValues.FIREBASE_MESSAGING_SENDER_ID ||
    (sameProject ? appletConfig.messagingSenderId : '');
  if (messagingSenderId) {
    config.messagingSenderId = messagingSenderId;
  }

  const measurementId =
    envValues.FIREBASE_MEASUREMENT_ID ||
    (sameProject ? appletConfig.measurementId : '');
  if (measurementId) {
    config.measurementId = measurementId;
  }

  return config;
}

module.exports = {
  parseEnvFile,
  loadFirebaseConfig,
};
