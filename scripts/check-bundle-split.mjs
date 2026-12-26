import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const VR_CHUNK_NAME_RE = /(?:^|\/)(?:InGameApp|three)(?:[-.].*)?\.js$/i;
const THREE_MARKER = 'WebGLRenderer';
const STATIC_IMPORT_RE =
  /(?:^|[;\s}])import(?:\s*['"`](\.[^'"`]+\.js)['"`]|(?:\s+(?:[\w$]+(?:\s*,\s*(?:\{[^}]*\}|\*\s+as\s+[\w$]+))?|\*\s+as\s+[\w$]+)|\s*\{[^}]*\})\s*from\s*['"`](\.[^'"`]+\.js)['"`])/g;
const HTML_TAG_RE = /<(link|script)\b[^>]*>/gi;
const ATTR_RE = (name) => new RegExp(`\\b${name}\\s*=\\s*(['"])([^'"]+)\\1`, 'i');

function fail(message) {
  console.error(`[check-bundle-split] ÉCHEC : ${message}`);
  process.exit(1);
}

function formatSize(bytes) {
  return `${(bytes / 1024).toFixed(2)} Ko`;
}

function normalizeAssetPath(rawRef, baseDir, distDir) {
  const cleaned = rawRef.replace(/^\.\//, '').split(/[?#]/)[0];
  if (rawRef.startsWith('./') || rawRef.startsWith('../')) {
    return resolve(baseDir, rawRef.split(/[?#]/)[0]);
  }
  return resolve(distDir, cleaned);
}

function isVrChunk(filePath) {
  const normalized = filePath.replaceAll('\\', '/');
  if (VR_CHUNK_NAME_RE.test(normalized)) {
    return { hit: true, reason: 'nom de chunk VR/three.js' };
  }
  if (existsSync(filePath)) {
    const content = readFileSync(filePath, 'utf8');
    if (content.includes(THREE_MARKER)) {
      return { hit: true, reason: `marqueur "${THREE_MARKER}" détecté` };
    }
  }
  return { hit: false, reason: '' };
}

function extractStaticImports(filePath) {
  const content = readFileSync(filePath, 'utf8');
  const results = [];
  STATIC_IMPORT_RE.lastIndex = 0;
  let match;
  while ((match = STATIC_IMPORT_RE.exec(content)) !== null) {
    results.push(match[1] ?? match[2]);
  }
  return results;
}

function checkStaticGraph(startFile, label, distDir) {
  const visited = new Set();
  const stack = [resolve(startFile)];

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || visited.has(current)) continue;
    visited.add(current);

    if (!existsSync(current)) continue;

    if (current !== resolve(startFile)) {
      const check = isVrChunk(current);
      if (check.hit) {
        fail(
          `${label} importe statiquement ${current.replace(distDir + '/', '')} (${check.reason}).`,
        );
      }
    } else {
      const check = isVrChunk(current);
      if (check.hit) {
        fail(`${label} (${current.replace(distDir + '/', '')}) contient le code VR (${check.reason}).`);
      }
    }

    for (const specifier of extractStaticImports(current)) {
      const target = resolve(dirname(current), specifier);
      if (!visited.has(target)) {
        stack.push(target);
      }
    }
  }
}

const distDir = resolve(process.argv[2] ?? 'dist');
const indexPath = join(distDir, 'index.html');
const assetsDir = join(distDir, 'assets');

if (!existsSync(indexPath)) {
  fail(`Fichier introuvable : ${indexPath}. Lancez d'abord "npm run build".`);
}

const html = readFileSync(indexPath, 'utf8');
const entryScripts = [];
const preloads = [];

let tagMatch;
while ((tagMatch = HTML_TAG_RE.exec(html)) !== null) {
  const tag = tagMatch[0];
  const tagName = tagMatch[1].toLowerCase();
  if (tagName === 'link') {
    const rel = ATTR_RE('rel').exec(tag)?.[2]?.toLowerCase() ?? '';
    const href = ATTR_RE('href').exec(tag)?.[2];
    if (rel === 'modulepreload' && href) {
      preloads.push(href);
    }
  } else if (tagName === 'script') {
    const type = ATTR_RE('type').exec(tag)?.[2]?.toLowerCase() ?? '';
    const src = ATTR_RE('src').exec(tag)?.[2];
    if (type === 'module' && src) {
      entryScripts.push(src);
    }
  }
}

if (entryScripts.length === 0) {
  fail('Aucun <script type="module"> trouvé dans dist/index.html.');
}

// 1. Aucun <link rel="modulepreload"> vers un chunk VR / three.js dans index.html.
for (const href of preloads) {
  const target = normalizeAssetPath(href, distDir, distDir);
  const check = isVrChunk(target);
  if (check.hit) {
    fail(
      `dist/index.html précharge le chunk VR via <link rel="modulepreload" href="${href}"> (${check.reason}).`,
    );
  }
}

// 2. Aucun script d'entrée ne doit contenir ni importer statiquement InGameApp / three.js.
for (const src of entryScripts) {
  const target = normalizeAssetPath(src, distDir, distDir);
  if (!existsSync(target)) {
    fail(`Script d'entrée introuvable : ${target}.`);
  }
  checkStaticGraph(target, `Le chunk d'entrée ${src}`, distDir);
}

// 3. Le chunk MobileApp ne doit pas importer statiquement InGameApp / three.js.
if (existsSync(assetsDir)) {
  const jsFiles = readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
  const mobileChunks = jsFiles.filter((f) => /^MobileApp[-.].*\.js$/.test(f));
  for (const mobileFile of mobileChunks) {
    checkStaticGraph(join(assetsDir, mobileFile), `Le chunk mobile ${mobileFile}`, distDir);
  }

  const vrChunks = jsFiles.filter((f) => VR_CHUNK_NAME_RE.test(f));
  if (vrChunks.length === 0) {
    fail('Aucun chunk VR séparé (InGameApp-*.js) trouvé dans dist/assets.');
  }

  const report = jsFiles.map((file) => {
    const data = readFileSync(join(assetsDir, file));
    return `  - ${file}: ${formatSize(data.byteLength)} (gzip ${formatSize(gzipSync(data).byteLength)})`;
  });
  console.log('[check-bundle-split] OK : InGameApp / three.js isolés hors du chemin critique mobile.');
  console.log(report.join('\n'));
} else {
  fail(`Dossier introuvable : ${assetsDir}.`);
}
