// build_pak.js (クォーテーションなしHTMLタグ・複数JS/CSS完全対応版)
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
  '.eot': 'application/vnd.ms-fontobject',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.xml': 'application/xml'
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

// 1. index.html を検索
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

const rootDir = path.dirname(indexPath);
const gameFiles = walkDir(rootDir, rootDir);

// 2. 全アセットのBase64マップとCSS/JSテキストマップを構築
const assetMap = {};
const textMap = {};

for (const file of gameFiles) {
  const ext = path.extname(file.relPath).toLowerCase();
  if (ext === '.js' || ext === '.css') {
    textMap[file.relPath] = fs.readFileSync(file.fullPath, 'utf8');
  } else if (file.relPath.toLowerCase() !== 'index.html' && file.relPath !== 'build_pak.js') {
    const mime = MIME_TYPES[ext] || 'application/octet-stream';
    const b64 = fs.readFileSync(file.fullPath).toString('base64');
    assetMap[file.relPath] = `data:${mime};base64,${b64}`;
  }
}

// 3. CSSとJS内のアセット参照パスをData URIに置換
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

// 4. HTMLの読み込みと外部CSS/JSのインライン化（クォーテーションあり・なし両対応）
let html = fs.readFileSync(indexPath, 'utf8');
html = replaceAssets(html);

html = html.replace(/<link\b[^>]*>/gi, (tag) => {
  const m = tag.match(/\bhref\s*=\s*(?:["']([^"']+)["']|([^\s>]+))/i);
  if (m) {
    const rawHref = m[1] || m[2];
    const cleanHref = rawHref.replace(/^\.?\//, '').split('?')[0];
    if (textMap[cleanHref]) {
      return `<style>\n${textMap[cleanHref]}\n</style>`;
    }
  }
  return tag;
});

html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (tag) => {
  const m = tag.match(/\bsrc\s*=\s*(?:["']([^"']+)["']|([^\s>]+))/i);
  if (m) {
    const rawSrc = m[1] || m[2];
    const cleanSrc = rawSrc.replace(/^\.?\//, '').split('?')[0];
    if (textMap[cleanSrc]) {
      return `<script>\n${textMap[cleanSrc]}\n</script>`;
    }
  }
  return tag;
});

// 5. 動的パス解決＆ストレージ保護シムを注入
const runtimeShim = `<script>
(function() {
  const ASSETS = ${JSON.stringify(assetMap)};
  function resolveAsset(url) {
    if (typeof url !== 'string' || url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('http')) return url;
    const clean = url.replace(/^\\.?\\//, '').split('?')[0];
    return ASSETS[clean] || url;
  }

  const _mem = {};
  const safeStore = {
    getItem: k => Object.prototype.hasOwnProperty.call(_mem, k) ? _mem[k] : null,
    setItem: (k, v) => { _mem[k] = String(v); },
    removeItem: k => { delete _mem[k]; },
    clear: () => { for (const k in _mem) delete _mem[k]; }
  };
  try { window.localStorage.getItem('t'); } catch (e) { Object.defineProperty(window, 'localStorage', { value: safeStore }); }
  try { window.sessionStorage.getItem('t'); } catch (e) { Object.defineProperty(window, 'sessionStorage', { value: safeStore }); }

  const imgDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
  if (imgDesc && imgDesc.set) {
    Object.defineProperty(HTMLImageElement.prototype, 'src', {
      set(val) { imgDesc.set.call(this, resolveAsset(val)); },
      get() { return imgDesc.get.call(this); }
    });
  }

  const mediaDesc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
  if (mediaDesc && mediaDesc.set) {
    Object.defineProperty(HTMLMediaElement.prototype, 'src', {
      set(val) { mediaDesc.set.call(this, resolveAsset(val)); },
      get() { return mediaDesc.get.call(this); }
    });
  }
  const OrigAudio = window.Audio;
  window.Audio = function(src) { return new OrigAudio(src ? resolveAsset(src) : undefined); };

  const origFetch = window.fetch;
  window.fetch = function(input, init) {
    if (typeof input === 'string') input = resolveAsset(input);
    return origFetch.call(this, input, init);
  };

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
console.log(`Successfully built dist/${outName} (${Buffer.byteLength(html, 'utf8')} bytes)`);
