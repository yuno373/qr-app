const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const MAX_BYTES = 200 * 1024 * 1024;
const PART_BYTES = 40 * 1024 * 1024; // Supabase free plan per-file limit is 50MB
const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SB_KEY = process.env.SUPABASE_SECRET_KEY || '';
const BUCKET = 'qr-files';

const index = fs.readFileSync(path.join(__dirname, 'index.html'));

function sbHeaders(extra) {
  return Object.assign({ apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY }, extra || {});
}

async function sbFetch(p, opts) {
  const r = await fetch(SB_URL + p, opts);
  if (!r.ok) throw new Error(p + ' -> ' + r.status + ' ' + (await r.text()).slice(0, 200));
  return r;
}

async function uploadPart(id, i, buf) {
  await sbFetch('/storage/v1/object/' + BUCKET + '/' + id + '/' + i, {
    method: 'POST',
    headers: sbHeaders({ 'Content-Type': 'application/octet-stream', 'x-upsert': 'true' }),
    body: buf
  });
}

async function deleteFile(id, parts) {
  const prefixes = [];
  for (let i = 0; i < parts; i++) prefixes.push(id + '/' + i);
  try {
    await sbFetch('/storage/v1/object/' + BUCKET, {
      method: 'DELETE',
      headers: sbHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefixes })
    });
  } catch (e) { console.error('storage delete', e.message); }
  try {
    await sbFetch('/rest/v1/qr_files?id=eq.' + encodeURIComponent(id), {
      method: 'DELETE', headers: sbHeaders()
    });
  } catch (e) { console.error('row delete', e.message); }
}

async function cleanup() {
  if (!SB_URL || !SB_KEY) return;
  try {
    const r = await sbFetch('/rest/v1/qr_files?expires_at=lt.' + Date.now() + '&select=id,parts&limit=50', { headers: sbHeaders() });
    const rows = await r.json();
    for (const row of rows) await deleteFile(row.id, row.parts || 1);
  } catch (e) { console.error('cleanup', e.message); }
}
setInterval(cleanup, 10 * 60 * 1000).unref();
cleanup();

const ADMIN_HTML = fs.readFileSync(path.join(__dirname, 'admin.html'));
let QA_HTML = ''; try { QA_HTML = fs.readFileSync(path.join(__dirname, 'qa.html')); } catch (e) {}
const qaQueue = new Map();
let STAGE_HTML=''; try{STAGE_HTML=fs.readFileSync(path.join(__dirname,'stage.html'));}catch(e){}
let stageText='',stageAt=0,stageSlide=null,stageSlideAt=0;
const judges = new Map();
let warmAt = 0;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(index);
  }
  if (req.method === 'GET' && url.pathname === '/qa') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(QA_HTML);
  }
  if (req.method === 'POST' && url.pathname === '/api/qa') {
    let body = '';
    req.on('data', c => { body += c; if (body.length > 20000) req.destroy(); });
    req.on('end', () => {
      try {
        const { q, memo } = JSON.parse(body || '{}');
        const id = crypto.randomBytes(6).toString('base64url');
        qaQueue.set(id, { q: String(q || '').slice(0, 500), memo: String(memo || '').slice(0, 4000), answer: '', at: Date.now() });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id }));
      } catch (e) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end('{}'); }
    });
    return;
  }
  if (req.method === 'GET' && url.pathname.startsWith('/api/qa-status/')) {
    const item = qaQueue.get(url.pathname.slice(15));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ answer: item ? item.answer : '' }));
  }
  if (req.method === 'GET' && url.pathname === '/api/qa-pending') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify([...qaQueue.entries()].filter(([, v]) => !v.answer).map(([id, v]) => ({ id, q: v.q, memo: v.memo, at: v.at }))));
  }
  if (req.method === 'POST' && url.pathname.startsWith('/api/qa-answer/') && url.searchParams.get('key') === process.env.ADMIN_KEY) {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const item = qaQueue.get(url.pathname.slice(15));
      try { if (item) item.answer = String(JSON.parse(body || '{}').answer || ''); } catch (e) {}
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: !!item }));
    });
    return;
  }
  if (req.method === 'GET' && url.pathname === '/stage') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(STAGE_HTML);
  }
  if (req.method === 'POST' && url.pathname === '/api/stage') {
    let body=''; req.on('data',c=>{body+=c;}); req.on('end',()=>{
      try{ stageText=String(JSON.parse(body||'{}').text||'').slice(0,1000); stageAt=Date.now(); }catch(e){}
      res.writeHead(200,{'Content-Type':'application/json'}); res.end('{}');
    }); return;
  }
  if (req.method === 'GET' && url.pathname === '/api/stage-latest') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ text: stageText, at: stageAt, slide: stageSlide, slideAt: stageSlideAt }));
  }
  if (req.method === 'POST' && url.pathname === '/api/stage-slide' && url.searchParams.get('key') === process.env.ADMIN_KEY) {
    let body=''; req.on('data',c=>{body+=c;}); req.on('end',()=>{
      try{ stageSlide=JSON.parse(body||'{}'); stageSlideAt=Date.now(); }catch(e){}
      res.writeHead(200,{'Content-Type':'application/json'}); res.end('{}');
    }); return;
  }
  if (req.method === 'POST' && url.pathname === '/upload') {
    if (!SB_URL || !SB_KEY) { res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'storage not configured' })); }
    const name = (url.searchParams.get('name') || 'file').slice(0, 200);
    const type = (url.searchParams.get('type') || 'application/octet-stream').slice(0, 100);
    const lifeMin = Math.min(Math.max(parseInt(url.searchParams.get('life') || '60', 10) || 60, 1), 10080);
    const id = crypto.randomBytes(9).toString('base64url');
    let size = 0, parts = 0, chunks = [], chunksLen = 0, failed = false;
    const flush = async () => {
      if (!chunksLen && parts > 0) return;
      const buf = Buffer.concat(chunks, chunksLen);
      chunks = []; chunksLen = 0;
      await uploadPart(id, parts, buf);
      parts++;
    };
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > MAX_BYTES) { failed = true; break; }
        chunks.push(chunk); chunksLen += chunk.length;
        if (chunksLen >= PART_BYTES) await flush();
      }
      if (failed) {
        await deleteFile(id, parts);
        res.writeHead(413, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'file too large' }));
      }
      await flush();
      const expiresAt = Date.now() + lifeMin * 60 * 1000;
      await sbFetch('/rest/v1/qr_files', {
        method: 'POST',
        headers: sbHeaders({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }),
        body: JSON.stringify({ id, name, type, parts, size, expires_at: expiresAt })
      });
      const proto = req.headers['x-forwarded-proto'] || 'http';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ url: proto + '://' + req.headers.host + '/f/' + id, expiresAt }));
    } catch (e) {
      console.error('upload', e.message);
      await deleteFile(id, parts).catch(() => {});
      if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'upload failed' })); }
      return;
    }
  }
  if ((req.method === 'GET' || req.method === 'HEAD') && url.pathname.startsWith('/f/')) {
    const id = url.pathname.slice(3);
    try {
      const r = await sbFetch('/rest/v1/qr_files?id=eq.' + encodeURIComponent(id) + '&select=*', { headers: sbHeaders() });
      const rows = await r.json();
      const f = rows[0];
      const now = Date.now();
      if (!f || Number(f.expires_at) <= now) {
        if (f) deleteFile(f.id, f.parts || 1);
        res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(req.method === 'HEAD' ? undefined : '<!doctype html><html lang="ja"><meta charset="utf-8"><title>期限切れ</title><body style="font-family:sans-serif;padding:2rem"><h1>このリンクは期限切れです</h1><p>ファイルは期限が来ると自動削除されます。もう一度QRコードを作成してください。</p></body></html>');
      }
      // Same-device cache only until expiry: repeated previews/downloads on one
      // device must not re-spend Render bandwidth, and nothing may be served
      // from cache after the link expires (max-age ends at expiry, then
      // must-revalidate forces a fresh check that returns 410 above).
      const expiresAt = Number(f.expires_at);
      const maxAge = Math.max(0, Math.floor((expiresAt - now) / 1000));
      const etag = '"' + id + '-' + Number(f.size) + '"';
      const cacheHeaders = {
        'Cache-Control': 'private, max-age=' + maxAge + ', must-revalidate',
        'Expires': new Date(expiresAt).toUTCString(),
        'ETag': etag
      };
      const inm = req.headers['if-none-match'];
      if (!req.headers.range && inm && inm.split(',').map(s => s.trim().replace(/^W\//, '')).includes(etag)) {
        res.writeHead(304, cacheHeaders);
        return res.end();
      }
      const size = Number(f.size);
      const disp = (url.searchParams.get('dl') === '1' ? 'attachment' : 'inline') + "; filename*=UTF-8''" + encodeURIComponent(f.name || 'file');
      const PART = 40 * 1024 * 1024;
      let start = 0, end = size - 1, status = 200;
      const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if (range && url.searchParams.get('dl') !== '1') {
        if (range[1] === '' && range[2] !== '') start = Math.max(0, size - Number(range[2]));
        else { start = Number(range[1] || 0); if (range[2] !== '') end = Math.min(size - 1, Number(range[2])); }
        if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': 'bytes */' + size }); return res.end(); }
        status = 206;
      }
      const headers = {
        'Content-Type': f.type || 'application/octet-stream',
        'Content-Length': end - start + 1,
        'Content-Disposition': disp,
        'Accept-Ranges': 'bytes',
        'X-Content-Type-Options': 'nosniff'
      };
      Object.assign(headers, cacheHeaders);
      if (status === 206) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + size;
      res.writeHead(status, headers);
      if (req.method === 'HEAD') return res.end();
      const firstPart = Math.floor(start / PART), lastPart = Math.floor(end / PART);
      for (let i = firstPart; i <= lastPart; i++) {
        const pr = await sbFetch('/storage/v1/object/' + BUCKET + '/' + id + '/' + i, { headers: sbHeaders() });
        const buf = Buffer.from(await pr.arrayBuffer());
        const sOff = i === firstPart ? start - i * PART : 0;
        const eOff = i === lastPart ? end - i * PART + 1 : buf.length;
        res.write(buf.subarray(sOff, eOff));
      }
      return res.end();
    } catch (e) {
      console.error('download', e.message);
      if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Error'); }
      else res.end();
      return;
    }
  }
  if (req.method === 'GET' && url.pathname === '/admin') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return res.end(ADMIN_HTML);
  }
  function bitsDist(given, ref) { if (!ref || !given || given.length !== ref.length) return 999; let d = 0; for (let i = 0; i < ref.length; i++) if (ref[i] !== given[i]) d++; return d; }
  function cardCheck() {
    const dist = bitsDist(url.searchParams.get('hash'), process.env.REF_HASH || '');
    const dist2 = bitsDist(url.searchParams.get('hash2'), process.env.REF_HASH2 || '');
    const refCol = (process.env.REF_COL || '').split(',').map(Number);
    const col = (url.searchParams.get('col') || '').split(',').map(Number);
    let colDist = 999;
    if (refCol.length === 48 && col.length === 48 && col.every(n => Number.isFinite(n))) {
      const norm = c => { const m = c.reduce((a, v) => a + v, 0) / 48; const sd = Math.sqrt(c.reduce((a, v) => a + (v - m) * (v - m), 0) / 48) || 1; return c.map(v => (v - m) / sd); };
      const a = norm(refCol), b = norm(col);
      colDist = a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / 48;
    }
    return { dist, dist2, colDist: Math.round(colDist * 100) / 100, ok: dist <= 20 && dist2 <= 100 && colDist <= 0.65 };
  }
  if (req.method === 'GET' && url.pathname === '/api/checkhash') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify(cardCheck()));
  }
  if (req.method === 'POST' && url.pathname === '/api/judge') {
    let body = '';
    for await (const c of req) { body += c; if (body.length > 3000000) break; }
    try {
      const { img } = JSON.parse(body || '{}');
      if (!img || !img.startsWith('data:image/jpeg;base64,')) throw new Error('bad');
      const jid = crypto.randomBytes(6).toString('base64url');
      judges.set(jid, { img, status: 'pending', at: Date.now() });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ id: jid }));
    } catch (e) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'bad' })); }
  }
  if (req.method === 'POST' && url.pathname === '/api/judge-ocr') {
    let body = '';
    for await (const c of req) { body += c; if (body.length > 100000) break; }
    try {
      const text = String(JSON.parse(body || '{}').text || '').replace(/\s/g, '');
      const nameOk = text.includes('大見') || text.includes('唯希') || text.includes('大見唯希');
      const yearOk = /令和8|和8|8年4|8年/.test(text) && !/令和7|和7年|7年4月/.test(text);
      if (nameOk && yearOk) {
        const jid = crypto.randomBytes(6).toString('base64url');
        judges.set(jid, { img: '', status: 'approved', at: Date.now() });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ ok: true, id: jid }));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false }));
    } catch (e) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false })); }
  }
  if (req.method === 'POST' && url.pathname === '/api/judge-warm') {
    warmAt = Date.now();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true }));
  }
  if (req.method === 'GET' && url.pathname === '/api/judge-pending') {
    const pend = [...judges.values()].filter(j => j.status === 'pending');
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ pending: pend.length, latest: pend.length ? Math.max(...pend.map(j => j.at)) : 0, warm: warmAt }));
  }
  if (req.method === 'GET' && url.pathname.startsWith('/api/judge-status/')) {
    const j = judges.get(url.pathname.slice(18));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ status: j ? j.status : 'gone' }));
  }
  if (req.method === 'GET' && url.pathname === '/api/judge-list' && url.searchParams.get('key') === process.env.ADMIN_KEY) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify([...judges.entries()].map(([id, j]) => ({ id, status: j.status, at: j.at }))));
  }
  if (req.method === 'GET' && url.pathname.startsWith('/api/judge-img/') && url.searchParams.get('key') === process.env.ADMIN_KEY) {
    const j = judges.get(url.pathname.slice(15));
    if (!j) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'image/jpeg' });
    return res.end(Buffer.from(j.img.split(',')[1], 'base64'));
  }
  if (req.method === 'POST' && url.pathname.startsWith('/api/judge-decide/') && url.searchParams.get('key') === process.env.ADMIN_KEY) {
    const j = judges.get(url.pathname.slice(18));
    if (j) j.status = url.searchParams.get('ok') === '1' ? 'approved' : 'rejected';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ status: j ? j.status : 'gone' }));
  }
  if (url.pathname.startsWith('/api/')) {
    const j = judges.get(url.searchParams.get('judge') || '');
    const judgeOk = j && j.status === 'approved' && Date.now() - j.at < 10 * 60 * 1000;
    if (!process.env.ADMIN_KEY || url.searchParams.get('key') !== process.env.ADMIN_KEY || (!cardCheck().ok && !judgeOk)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'unauthorized' }));
    }
    try {
      if (req.method === 'GET' && url.pathname === '/api/files') {
        const r = await sbFetch('/rest/v1/qr_files?select=*&order=expires_at.asc&limit=500', { headers: sbHeaders() });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(await r.json()));
      }
      if (req.method === 'POST' && url.pathname === '/api/delete') {
        let body = '';
        for await (const c of req) body += c;
        const { ids, all } = JSON.parse(body || '{}');
        let targets = ids || [];
        if (all) {
          const r = await sbFetch('/rest/v1/qr_files?select=id,parts&limit=500', { headers: sbHeaders() });
          const rows = await r.json();
          for (const row of rows) await deleteFile(row.id, row.parts || 1);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ deleted: rows.length }));
        }
        let n = 0;
        for (const id of targets) {
          const r = await sbFetch('/rest/v1/qr_files?id=eq.' + encodeURIComponent(id) + '&select=id,parts', { headers: sbHeaders() });
          const rows = await r.json();
          if (rows[0]) { await deleteFile(rows[0].id, rows[0].parts || 1); n++; }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ deleted: n }));
      }
    } catch (e) {
      console.error('admin', e.message);
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'failed' }));
    }
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});
server.listen(PORT, () => console.log('listening on', PORT));
