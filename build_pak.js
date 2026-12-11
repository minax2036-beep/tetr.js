// build_pak.js (docs/index.html & 動的アセット読み込み完全対応版)
const fs = require('fs');
const path = require('path');

const MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
  '.dat': 'application/octet-stream',
  '.map': 'application/octet-stream'
};

function walkDir(dir, baseDir = dir) {
  let results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist') continue;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results = results.concat(walkDir(fullPath, baseDir));
    } else {
      const relPath = path.relative(baseDir, fullPath).replace(/\\/g, '/');
      results.push({ fullPath, relPath });
    }
  }
  return results;
}

// 1. docs/index.html を優先して検索（なければルートや他の場所の index.html）
let indexPath = null;
if (fs.existsSync('docs/index.html')) {
  indexPath = 'docs/index.html';
} else if (fs.existsSync('index.html')) {
  indexPath = 'index.html';
} else {
  const all = walkDir('.');
  const found = all.find(f => f.relPath.toLowerCase().endsWith('index.html'));
  if (found) indexPath = found.fullPath;
}

if (!indexPath) {
  console.error('Error: index.html not found.');
  process.exit(1);
}

console.log(`Target entry: ${indexPath}`);
const rootDir = path.dirname(indexPath);
const gameFiles = walkDir(rootDir, rootDir);

// 2. 全アセットのBase64マップとCSS/JSテキストマップを構築
const assetMap = {};
const textMap = {};

for (const file of gameFiles) {
  const ext = path.extname(file.relPath).toLowerCase();
  if (ext === '.js' || ext === '.css') {
    textMap[file.relPath] = fs.readFileSync(file.fullPath, 'utf8');
  } else if (file.relPath.toLowerCase() !== 'index.html') {
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const b64 = fs.readFileSync(file.fullPath).toString('base64');
    assetMap[file.relPath] = `data:${mime};base64,${b64}`;
  }
}

// 3. 静的文字列置換（CSS/JS内の明示的なパス）
function replaceAssets(code) {
  const sortedPaths = Object.keys(assetMap).sort((a, b) => b.length - a.length);
  for (const relPath of sortedPaths) {
    const dataUri = assetMap[relPath];
    for (const p of [`./${relPath}`, `/${relPath}`, relPath]) {
      code = code.split(`"${p}"`).join(`"${dataUri}"`);
      code = code.split(`'${p}'`).join(`'${dataUri}'`);
      code = code.split(`(${p})`).join(`(${dataUri})`);
    }
  }
  return code;
}

for (const key of Object.keys(textMap)) {
  textMap[key] = replaceAssets(textMap[key]);
}

// 4. HTMLの読み込みと外部CSS/JSのインライン化
let html = fs.readFileSync(indexPath, 'utf8');
html = replaceAssets(html);

html = html.replace(/<link[^>]+href=["']([^"']+\.css(?:\?[^"']*)?)["'][^>]*>/gi, (match, href) => {
  const cleanHref = href.replace(/^\.?\//, '').split('?')[0];
  return textMap[cleanHref] ? `<style>\n${textMap[cleanHref]}\n</style>` : match;
});

html = html.replace(/<script[^>]+src=["']([^"']+\.js(?:\?[^"']*)?)["'][^>]*><\/script>/gi, (match, src) => {
  const cleanSrc = src.replace(/^\.?\//, '').split('?')[0];
  return textMap[cleanSrc] ? `<script>\n${textMap[cleanSrc]}\n</script>` : match;
});

// 5. 動的パス解決（Image, Audio, fetch, XHR）＆ストレージ保護シムを注入
const runtimeShim = `<script>
(function() {
  const ASSETS = ${JSON.stringify(assetMap)};
  function resolveAsset(url) {
    if (typeof url !== 'string' || url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('http')) return url;
    const clean = url.replace(/^\\.?\\//, '').split('?')[0];
    return ASSETS[clean] || url;
  }

  // localStorage / sessionStorage 保護
  const _mem = {};
  const safeStore = {
    getItem: k => Object.prototype.hasOwnProperty.call(_mem, k) ? _mem[k] : null,
    setItem: (k, v) => { _mem[k] = String(v); },
    removeItem: k => { delete _mem[k]; },
    clear: () => { for (const k in _mem) delete _mem[k]; }
  };
  try { window.localStorage.getItem('t'); } catch (e) { Object.defineProperty(window, 'localStorage', { value: safeStore }); }
  try { window.sessionStorage.getItem('t'); } catch (e) { Object.defineProperty(window, 'sessionStorage', { value: safeStore }); }

  // Image.src の動的フック
  const imgDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  if (imgDesc && imgDesc.set) {
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      set(val) { imgDesc.set.call(this, resolveAsset(val)); },
      get() { return imgDesc.get.call(this); }
    });
  }

  // Audio / HTMLMediaElement.src の動的フック
  const mediaDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
  if (mediaDesc && mediaDesc.set) {
    Object.defineProperty(HTMLMediaElement.prototype, 'src', {
      set(val) { mediaDesc.set.call(this, resolveAsset(val)); },
      get() { return mediaDesc.get.call(this); }
    });
  }
  const OrigAudio = window.Audio;
  window.Audio = function(src) { return new OrigAudio(src ? resolveAsset(src) : undefined); };

  // fetch の動的フック（ステージJSON等の読み込み用）
  const origFetch = window.fetch;
  window.fetch = function(input, init) {
    if (typeof input === 'string') input = resolveAsset(input);
    return origFetch.call(this, input, init);
  };

  // XMLHttpRequest の動的フック
  const origOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url, ...rest) {
    return origOpen.call(this, method, resolveAsset(url), ...rest);
  };
})();
</script>`;

if (/<head[^>]*>/i.test(html)) {
  html = html.replace(/<head[^>]*>/i, match => `${match}\n${runtimeShim}`);
} else {
  html = runtimeShim + '\n' + html;
}

// 6. 出力
const repoName = (process.env.GITHUB_REPOSITORY || 'game').split('/').pop().toLowerCase();
const outName = `${repoName}.pak.mod`;

fs.mkdirSync('dist', { recursive: true });
fs.writeFileSync(path.join('dist', outName), html, 'utf8');
console.log(`Successfully built dist/${outName} from ${rootDir}/ (${Buffer.byteLength(html, 'utf8')} bytes)`);

