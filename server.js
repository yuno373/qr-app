const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const PORT = process.env.PORT || 3000;
const MAX_BYTES = 200 * 1024 * 1024;
const PART_BYTES = 40 * 1024 * 1024;
const SB_URL = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SB_KEY = process.env.SUPABASE_SECRET_KEY || '';
const BUCKET = 'qr-files';
const index = fs.readFileSync(path.join(__dirname, 'index.html'));
function sbHeaders(extra) { return Object.assign({ apikey: SB_KEY, Authorization: 'Bearer ' + SB_KEY }, extra || {}); }
async function sbFetch(p, opts) { const r = await fetch(SB_URL + p, opts); if (!r.ok) throw new Error(p + ' -> ' + r.status + ' ' + (await r.text()).slice(0, 200)); return r; }
async function uploadPart(id, i, buf) { await sbFetch('/storage/v1/object/' + BUCKET + '/' + id + '/' + i, { method: 'POST', headers: sbHeaders({ 'Content-Type': 'application/octet-stream', 'x-upsert': 'true' }), body: buf }); }
async function deleteFile(id, parts) { const prefixes = []; for (let i = 0; i < parts; i++) prefixes.push(id + '/' + i); try { await sbFetch('/storage/v1/object/' + BUCKET, { method: 'DELETE', headers: sbHeaders({ 'Content-Type': 'application/json' }), body: JSON.stringify({ prefixes }) }); } catch (e) { console.error(e.message); } try { await sbFetch('/rest/v1/qr_files?id=eq.' + encodeURIComponent(id), { method: 'DELETE', headers: sbHeaders() }); } catch (e) { console.error(e.message); } }
async function cleanup() { if (!SB_URL || !SB_KEY) return; try { const r = await sbFetch('/rest/v1/qr_files?expires_at=lt.' + Date.now() + '&select=id,parts&limit=50', { headers: sbHeaders() }); const rows = await r.json(); for (const row of rows) await deleteFile(row.id, row.parts || 1); } catch (e) { console.error(e.message); } }
setInterval(cleanup, 10 * 60 * 1000).unref(); cleanup();
const ADMIN_HTML = `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>保存データ管理</title><body style="font-family:sans-serif;max-width:800px;margin:2rem auto;padding:0 1rem"><h1>保存データ管理</h1><div id="auth"><p>生徒手帳を枠いっぱいに写して、パスワードを入れてください。</p><div style="position:relative;max-width:560px"><video id="cam" autoplay playsinline style="width:100%;background:#000;border-radius:8px"></video><div style="position:absolute;inset:8% 4%;border:3px solid #4caf50;border-radius:8px;pointer-events:none"></div></div><p><input id="key" type="password" inputmode="numeric" placeholder="パスワード" style="padding:.5rem;width:50%"> <button onclick="verify()" style="padding:.5rem 1rem">認証する</button></p><p id="msg"></p></div><div id="panel" style="display:none"><p id="sum"></p><p><button onclick="del(false)" style="padding:.5rem 1rem">選択したものを削除</button> <button onclick="del(true)" style="padding:.5rem 1rem;color:#c00">全部削除</button></p><div id="list"></div></div><script>
let files=[],authQ='';const fmt=s=>s>1048576?(s/1048576).toFixed(1)+'MB':Math.max(1,Math.round(s/1024))+'KB';
navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}}).then(st=>{document.getElementById('cam').srcObject=st;}).catch(()=>{document.getElementById('msg').textContent='カメラを使えませんでした。ブラウザのカメラ許可を確認してください。';});
function hashOf(){const v=document.getElementById('cam'),c=document.createElement('canvas');c.width=9;c.height=8;const x=c.getContext('2d');x.drawImage(v,v.videoWidth*0.04,v.videoHeight*0.08,v.videoWidth*0.92,v.videoHeight*0.84,0,0,9,8);const d=x.getImageData(0,0,9,8).data,g=[];for(let i=0;i<72;i++)g.push(d[i*4]*0.3+d[i*4+1]*0.59+d[i*4+2]*0.11);let bits='';for(let r=0;r<8;r++)for(let col=0;col<8;col++)bits+=g[r*9+col]>g[r*9+col+1]?'1':'0';return bits;}
async function verify(){const key=document.getElementById('key').value,hash=hashOf();const r=await fetch('/api/files?key='+encodeURIComponent(key)+'&hash='+hash);if(!r.ok){document.getElementById('msg').textContent='認証できませんでした。生徒手帳を枠いっぱいに、まっすぐ写して、パスワードも確認してください。';return;}authQ='key='+encodeURIComponent(key)+'&hash='+hash;document.getElementById('auth').style.display='none';document.getElementById('panel').style.display='block';const v=document.getElementById('cam');if(v.srcObject)v.srcObject.getTracks().forEach(t=>t.stop());render(await r.json());}
function render(data){files=data;const total=files.reduce((a,f)=>a+Number(f.size),0);document.getElementById('sum').textContent=files.length+'件 / 合計 '+fmt(total)+'（上限1GB）';document.getElementById('list').innerHTML=files.map(f=>'<label style="display:block;padding:.6rem;border-bottom:1px solid #ddd"><input type="checkbox" value="'+f.id+'"> <a href="/f/'+f.id+'" target="_blank">'+f.name.replace(/</g,'&lt;')+'</a> '+fmt(Number(f.size))+' 期限: '+new Date(Number(f.expires_at)).toLocaleString('ja-JP')+'</label>').join('')||'<p>保存データはありません</p>';}
async function load(){const r=await fetch('/api/files?'+authQ);render(await r.json());}
async function del(all){const ids=[...document.querySelectorAll('input[type=checkbox]:checked')].map(c=>c.value);if(!all&&!ids.length){alert('削除するものを選んでください');return;}if(!confirm(all?'全部削除しますか？':'選択した'+ids.length+'件を削除しますか？'))return;const r=await fetch('/api/delete?'+authQ,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({ids,all})});const d=await r.json();alert(d.deleted+'件削除しました');load();}
</scr"+"ipt></body></html>`;
const server = http.createServer(async (req, res) => {
const url = new URL(req.url, 'http://localhost');
if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); return res.end(index); }
if (req.method === 'POST' && url.pathname === '/upload') {
if (!SB_URL || !SB_KEY) { res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'storage not configured' })); }
const name = (url.searchParams.get('name') || 'file').slice(0, 200);
const type = (url.searchParams.get('type') || 'application/octet-stream').slice(0, 100);
const lifeMin = Math.min(Math.max(parseInt(url.searchParams.get('life') || '60', 10) || 60, 1), 10080);
const id = crypto.randomBytes(9).toString('base64url');
let size = 0, parts = 0, chunks = [], chunksLen = 0, failed = false;
const flush = async () => { if (!chunksLen && parts > 0) return; const buf = Buffer.concat(chunks, chunksLen); chunks = []; chunksLen = 0; await uploadPart(id, parts, buf); parts++; };
try {
for await (const chunk of req) { size += chunk.length; if (size > MAX_BYTES) { failed = true; break; } chunks.push(chunk); chunksLen += chunk.length; if (chunksLen >= PART_BYTES) await flush(); }
if (failed) { await deleteFile(id, parts); res.writeHead(413, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'file too large' })); }
await flush();
const expiresAt = Date.now() + lifeMin * 60 * 1000;
await sbFetch('/rest/v1/qr_files', { method: 'POST', headers: sbHeaders({ 'Content-Type': 'application/json', Prefer: 'return=minimal' }), body: JSON.stringify({ id, name, type, parts, size, expires_at: expiresAt }) });
const proto = req.headers['x-forwarded-proto'] || 'http';
res.writeHead(200, { 'Content-Type': 'application/json' });
return res.end(JSON.stringify({ url: proto + '://' + req.headers.host + '/f/' + id, expiresAt }));
} catch (e) { console.error(e.message); await deleteFile(id, parts).catch(() => {}); if (!res.headersSent) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: 'upload failed' })); } return; }
}
if (req.method === 'GET' && url.pathname.startsWith('/f/')) {
const id = url.pathname.slice(3);
try {
const r = await sbFetch('/rest/v1/qr_files?id=eq.' + encodeURIComponent(id) + '&select=*', { headers: sbHeaders() });
const rows = await r.json(); const f = rows[0];
if (!f || Number(f.expires_at) <= Date.now()) { if (f) deleteFile(f.id, f.parts || 1); res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end('<!doctype html><html lang="ja"><meta charset="utf-8"><title>期限切れ</title><body style="font-family:sans-serif;padding:2rem"><h1>このリンクは期限切れです</h1><p>ファイルは期限が来ると自動削除されます。もう一度QRコードを作成してください。</p></body></html>'); }
res.writeHead(200, { 'Content-Type': f.type || 'application/octet-stream', 'Content-Length': Number(f.size), 'Content-Disposition': "inline; filename*=UTF-8''" + encodeURIComponent(f.name || 'file'), 'Cache-Control': 'private, max-age=0', 'X-Content-Type-Options': 'nosniff' });
for (let i = 0; i < (f.parts || 1); i++) { const pr = await sbFetch('/storage/v1/object/' + BUCKET + '/' + id + '/' + i, { headers: sbHeaders() }); res.write(Buffer.from(await pr.arrayBuffer())); }
return res.end();
} catch (e) { console.error(e.message); if (!res.headersSent) { res.writeHead(500); res.end('Error'); } else res.end(); return; }
}
if (req.method === 'GET' && url.pathname === '/admin') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }); return res.end(ADMIN_HTML.replace('</scr"+"ipt>', '</' + 'script>')); }
if (url.pathname.startsWith('/api/')) {
const refHash = process.env.REF_HASH || '';
const givenHash = url.searchParams.get('hash') || '';
let dist = 99;
if (refHash.length === 64 && givenHash.length === 64) { dist = 0; for (let i = 0; i < 64; i++) if (refHash[i] !== givenHash[i]) dist++; }
if (!process.env.ADMIN_KEY || url.searchParams.get('key') !== process.env.ADMIN_KEY || dist > 22) { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'unauthorized' })); }
try {
if (req.method === 'GET' && url.pathname === '/api/files') { const r = await sbFetch('/rest/v1/qr_files?select=*&order=expires_at.asc&limit=500', { headers: sbHeaders() }); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(await r.json())); }
if (req.method === 'POST' && url.pathname === '/api/delete') {
let body = ''; for await (const c of req) body += c;
const { ids, all } = JSON.parse(body || '{}');
if (all) { const r = await sbFetch('/rest/v1/qr_files?select=id,parts&limit=500', { headers: sbHeaders() }); const rows = await r.json(); for (const row of rows) await deleteFile(row.id, row.parts || 1); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ deleted: rows.length })); }
let n = 0;
for (const id of (ids || [])) { const r = await sbFetch('/rest/v1/qr_files?id=eq.' + encodeURIComponent(id) + '&select=id,parts', { headers: sbHeaders() }); const rows = await r.json(); if (rows[0]) { await deleteFile(rows[0].id, rows[0].parts || 1); n++; } }
res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ deleted: n }));
}
} catch (e) { console.error(e.message); res.writeHead(500, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'failed' })); }
}
res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Not found');
});
server.listen(PORT, () => console.log('listening on', PORT));
