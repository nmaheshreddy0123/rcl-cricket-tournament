const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { loadFirebaseConfig } = require('./firebase-config-loader');

const root = __dirname;
const dist = path.join(root, 'dist');
const sourceImages = path.join(root, 'images');
const distImages = path.join(dist, 'images');
const tailwindInputPath = path.join(root, 'src', 'tailwind.input.css');
const tailwindOutputPath = path.join(root, 'rcl-tailwind.css');

if (!fs.existsSync(path.join(root, 'index.html'))) {
  throw new Error('Cannot build: index.html was not found.');
}
if (!fs.existsSync(sourceImages)) {
  throw new Error('Cannot build: images/ was not found.');
}

// Recompile pre-built static Tailwind CSS whenever the input file exists
if (fs.existsSync(tailwindInputPath)) {
  const tailwindBin = path.join(root, 'node_modules', '.bin', 'tailwindcss');
  if (fs.existsSync(tailwindBin)) {
    execFileSync(tailwindBin, ['-i', tailwindInputPath, '-o', tailwindOutputPath, '--minify'], {
      cwd: root,
      stdio: 'pipe',
    });
  }
}

if (!fs.existsSync(tailwindOutputPath)) {
  throw new Error('Cannot build: rcl-tailwind.css was not found.');
}

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
fs.cpSync(sourceImages, distImages, {
  recursive: true,
  filter: (sourcePath) => path.basename(sourcePath) !== 'README.md',
});
const sourcePublicAssets = path.join(root, 'public', 'assets');
if (fs.existsSync(sourcePublicAssets)) {
  fs.cpSync(sourcePublicAssets, path.join(dist, 'assets'), { recursive: true });
}
const firebaseConfig = loadFirebaseConfig(root);
fs.writeFileSync(path.join(dist, 'firebase-config.json'), `${JSON.stringify(firebaseConfig, null, 2)}\n`);

for (const staticFile of ['favicon.ico', 'robots.txt', 'sitemap.xml']) {
  const srcPath = path.join(root, staticFile);
  if (fs.existsSync(srcPath)) {
    fs.copyFileSync(srcPath, path.join(dist, staticFile));
  }
}

// Keep source URLs rooted at /images locally while making them deploy-safe.
let html = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
  .replace(/(["'])\/images\//g, '$1./images/');

// Emit content-hashed static Tailwind CSS for immutable browser caching
const tailwindCss = fs.readFileSync(tailwindOutputPath, 'utf8');
const tailwindHash = crypto.createHash('sha256').update(tailwindCss).digest('hex').slice(0, 10);
const tailwindFilename = `rcl-tailwind.${tailwindHash}.css`;
fs.writeFileSync(path.join(dist, tailwindFilename), tailwindCss);
html = html.replace(/href=["']\.\/rcl-tailwind\.css["']/, `href="./${tailwindFilename}"`);

// Extract large inline <style> inside <head> into an external hashed CSS file
// so </head> closes within ~4 KB and WhatsApp / social link scrapers always parse og:image cleanly.
const initialHeadClose = html.indexOf('</head>');
if (initialHeadClose !== -1) {
  const headHtml = html.slice(0, initialHeadClose);
  const styleMatch = headHtml.match(/<style>([\s\S]*?)<\/style>/);
  if (styleMatch) {
    const cssContent = styleMatch[1];
    const cssHash = crypto.createHash('sha256').update(cssContent).digest('hex').slice(0, 10);
    const cssFilename = `rcl-styles.${cssHash}.css`;
    fs.writeFileSync(path.join(dist, cssFilename), cssContent);
    const updatedHead = headHtml.replace(
      styleMatch[0],
      `<link rel="stylesheet" href="./${cssFilename}" />`
    );
    html = updatedHead + html.slice(initialHeadClose);
  }
}

// Extract large inline <script type="module"> into an external hashed JS file for long-term browser caching
let extractedAppJs = '';
let appJsFilename = '';
const moduleScriptMatch = html.match(/<script\s+type=["']module["']>([\s\S]*?)<\/script>/);
if (moduleScriptMatch && moduleScriptMatch[1].length > 8192) {
  extractedAppJs = moduleScriptMatch[1];
  const jsHash = crypto.createHash('sha256').update(extractedAppJs).digest('hex').slice(0, 10);
  appJsFilename = `rcl-app.${jsHash}.js`;
  fs.writeFileSync(path.join(dist, appJsFilename), extractedAppJs);
  html = html.replace(
    moduleScriptMatch[0],
    `<script type="module" src="./${appJsFilename}"></script>`
  );
}

const serializedFirebaseConfig = JSON.stringify(firebaseConfig)
  .replace(/</g, '\\u003c')
  .replace(/>/g, '\\u003e')
  .replace(/&/g, '\\u0026')
  .replace(/\u2028/g, '\\u2028')
  .replace(/\u2029/g, '\\u2029');
const headCloseIndex = html.indexOf('</head>');
if (headCloseIndex !== -1) {
  const preloadAppTag = appJsFilename
    ? `<link rel="modulepreload" href="./${appJsFilename}" />`
    : '';
  html = `${html.slice(0, headCloseIndex)}${preloadAppTag}<script>window.__RCL_FIREBASE_CONFIG__=${serializedFirebaseConfig};</script>${html.slice(headCloseIndex)}`;
}
fs.writeFileSync(path.join(dist, 'index.html'), html);

// Catch missing or mis-cased assets during the build rather than after deploy (check HTML + extracted JS).
const assetReferences = [
  ...html.matchAll(/["'](\.\/images\/[^"']+)["']/g),
  ...extractedAppJs.matchAll(/["'](\.\/images\/[^"']+)["']/g),
];
for (const [, url] of assetReferences) {
  let relativePath;
  try {
    relativePath = decodeURIComponent(url.split(/[?#]/)[0].slice('./'.length));
  } catch {
    throw new Error(`Cannot build: invalid URL encoding in asset path ${url}`);
  }
  const assetPath = path.resolve(dist, relativePath);
  if (!assetPath.startsWith(`${path.resolve(distImages)}${path.sep}`)) {
    throw new Error(`Cannot build: invalid asset path outside images/: ${url}`);
  }
  if (!fs.existsSync(assetPath)) {
    if (/\.mp4$/i.test(relativePath)) {
      console.warn(`Warning: referenced video asset is not bundled locally: ${url}`);
      continue;
    }
    throw new Error(`Cannot build: referenced asset is missing: ${url}`);
  }
}

console.log(`Built static site in ${dist} with ${assetReferences.length} verified image and media references.`);
