/**
 * E2E 静态服务 + API 反向代理。
 *
 * - /dashboard/*  -> dist/ (Angular baseHref=/dashboard/)
 * - /api/*        -> HEADSCALE_API (默认 http://127.0.0.1:8080)
 *
 * 用法: node e2e/serve.js  (端口 4321, 可用 PORT / HEADSCALE_API 环境变量覆盖)
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 4321);
const API = new URL(process.env.HEADSCALE_API || 'http://127.0.0.1:8080');

const DIST_CANDIDATES = [
  path.join(__dirname, '..', 'dist'),
  path.join(__dirname, '..', 'dist', 'browser'),
];
const DIST = DIST_CANDIDATES.find((d) => fs.existsSync(path.join(d, 'index.html')));
if (!DIST) {
  console.error('dist/index.html not found, run "npx ng build" first');
  process.exit(1);
}

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
};

function proxy(req, res) {
  const preq = http.request(
    {
      host: API.hostname,
      port: API.port || 80,
      method: req.method,
      path: req.url,
      headers: { ...req.headers, host: API.host },
    },
    (pres) => {
      res.writeHead(pres.statusCode, pres.headers);
      pres.pipe(res);
    },
  );
  preq.on('error', (e) => {
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: String(e) }));
  });
  req.pipe(preq);
}

function serveStatic(req, res) {
  const urlPath = decodeURIComponent(req.url.split('?')[0]);
  if (!urlPath.startsWith('/dashboard/')) {
    res.writeHead(404);
    return res.end('not found');
  }
  let file = path.join(DIST, urlPath.slice('/dashboard'.length));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(DIST, 'index.html');
  }
  // no-store: 避免浏览器缓存旧构建产物
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': 'no-store',
  });
  fs.createReadStream(file).pipe(res);
}

http
  .createServer((req, res) => {
    if (req.url.startsWith('/api/')) return proxy(req, res);
    serveStatic(req, res);
  })
  .listen(PORT, '127.0.0.1', () => {
    console.log(
      `e2e server on http://127.0.0.1:${PORT}/dashboard/ (api -> ${API.origin}, dist -> ${DIST})`,
    );
  });
