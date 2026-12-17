const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const MAX_BYTES = 200 * 1024 * 1024;
const DIR = path.join(require('os').tmpdir(), 'qr-uploads');
fs.mkdirSync(DIR, { recursive: true });
const files = new Map();

function cleanup() {
  const now = Date.now();
  for (const [id, f] of files) {
    if (f.expiresAt <= now) { fs.rm(f.filePath, { force: true }, () => {}); files.delete(id); }
  }
}
setInterval(cleanup, 60 * 1000).unref();

const index = fs.readFileSync(path.join(__dirname, 'index.html'));

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(index);
  }
  if (req.method === 'POST' && url.pathname === '/upload') {
    const name = (url.searchParams.get('name') || 'file').slice(0, 200);
    const type = (url.searchParams.get('type') || 'application/octet-stream').slice(0, 100);
    const lifeMin = Math.min(Math.max(parseInt(url.searchParams.get('life') || '60', 10) || 60, 1), 10080);
    const id = crypto.randomBytes(9).toString('base64url');
    const filePath = path.join(DIR, id);
    const out = fs.createWriteStream(filePath);
    let size = 0; let aborted = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BYTES && !aborted) {
        aborted = true;
        out.destroy(); fs.rm(filePath, { force: true }, () => {});
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'file too large' }));
        req.destroy();
      }
    });
    req.pipe(out);
    out.on('finish', () => {
      if (aborted) return;
      const expiresAt = Date.now() + lifeMin * 60 * 1000;
      files.set(id, { name, type, expiresAt, filePath });
      const proto = req.headers['x-forwarded-proto'] || 'http';
      const host = req.headers.host;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ url: proto + '://' + host + '/f/' + id, expiresAt }));
    });
    out.on('error', () => { if (!res.headersSent) { res.writeHead(500); res.end('{}'); } });
    return;
  }
  if (req.method === 'GET' && url.pathname.startsWith('/f/')) {
    const id = url.pathname.slice(3);
    const f = files.get(id);
    if (!f || f.expiresAt <= Date.now()) {
      res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><html lang="ja"><meta charset="utf-8"><title>期限切れ</title><body style="font-family:sans-serif;padding:2rem"><h1>このリンクは期限切れです</h1><p>ファイルは期限が来ると自動削除されます。もう一度QRコードを作成してください。</p></body></html>');
    }
    res.writeHead(200, {
      'Content-Type': f.type,
      'Content-Disposition': "inline; filename*=UTF-8''" + encodeURIComponent(f.name),
      'Cache-Control': 'private, max-age=0',
      'X-Content-Type-Options': 'nosniff'
    });
    return fs.createReadStream(f.filePath).pipe(res);
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});
server.listen(PORT, () => console.log('listening on', PORT));
