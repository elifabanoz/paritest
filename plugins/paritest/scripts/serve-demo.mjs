#!/usr/bin/env node
// Serves the bundled demo app (demo/web, a static Expo web export) on 127.0.0.1 for /paritest:demo.
// No dependencies. Unknown paths fall back to index.html (single-page app). Exits by itself after
// --ttl minutes so a forgotten server never keeps running.
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'demo', 'web');
const port = Number(arg('port', '8099'));
const ttlMin = Number(arg('ttl', '30'));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.woff2': 'font/woff2' };

if (!existsSync(path.join(root, 'index.html'))) {
  console.error(`paritest demo: ${root} has no index.html; the plugin's demo build is missing`);
  process.exit(1);
}

const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  let file = path.normalize(path.join(root, decodeURIComponent(url.pathname)));
  // Never serve anything outside the demo folder.
  if (file !== root && !file.startsWith(root + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  if (!existsSync(file) || statSync(file).isDirectory()) file = path.join(root, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
  createReadStream(file).pipe(res);
});

server.on('error', (err) => {
  console.error(`paritest demo: ${err.code === 'EADDRINUSE' ? `port ${port} is in use; pass --port <n>` : err.message}`);
  process.exit(1);
});
server.listen(port, '127.0.0.1', () => {
  console.log(`paritest demo ready: http://localhost:${port}`);
  setTimeout(() => {
    console.log('paritest demo: time limit reached, stopping');
    process.exit(0);
  }, ttlMin * 60_000).unref();
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => process.exit(0));
