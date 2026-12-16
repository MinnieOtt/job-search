// Shortlist server: serves the static app and proxies AI calls to the Gemini API.
// No dependencies. Node 20+. Config via environment variables (see README).
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 8080;
const KEY = process.env.GEMINI_API_KEY || '';
const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
const WEB = process.env.WEB_SEARCH !== 'off';
const PER_IP_HOUR = Number(process.env.RATE_LIMIT_PER_HOUR) || 30;
const DAILY_CAP = Number(process.env.DAILY_CAP) || 500; // protects your free quota / bill
const PUB = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

// --- simple in-memory limits (per instance; best-effort) ---
const hits = new Map();
let day = new Date().toDateString(), dayCount = 0;
function limited(ip) {
  const now = Date.now();
  if (new Date().toDateString() !== day) { day = new Date().toDateString(); dayCount = 0; }
  if (dayCount >= DAILY_CAP) return true;
  const h = (hits.get(ip) || []).filter(t => now - t < 3600e3);
  if (h.length >= PER_IP_HOUR) { hits.set(ip, h); return true; }
  h.push(now); hits.set(ip, h); dayCount++;
  return false;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < 3600e3)) hits.delete(k); }, 600e3).unref();

function send(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readBody(req, max) {
  return new Promise((ok, no) => {
    let d = '', n = 0;
    req.on('data', c => { n += c.length; if (n > max) { no(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else d += c; });
    req.on('end', () => ok(d));
    req.on('error', no);
  });
}
function extractJSON(t) {
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw Object.assign(new Error('model returned no JSON'), { status: 502 });
  return JSON.parse(t.slice(a, b + 1));
}

async function gemini(prompt, web) {
  const body = { contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig: { temperature: 0.4 } };
  // Search grounding can't be combined with JSON mode, so web calls parse JSON out of the text.
  if (web && WEB) body.tools = [{ google_search: {} }];
  else body.generationConfig.responseMimeType = 'application/json';
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': KEY },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(170e3),
  });
  if (r.status === 429) throw Object.assign(new Error('upstream rate limit'), { status: 429 });
  if (!r.ok) throw Object.assign(new Error(`upstream ${r.status}: ${(await r.text()).slice(0, 300)}`), { status: 502 });
  const j = await r.json();
  const text = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
  return extractJSON(text);
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.join(PUB, path.normalize(rel));
  if (!file.startsWith(PUB + path.sep)) { res.writeHead(404); return res.end('Not found'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'public, max-age=300' });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

http.createServer(async (req, res) => {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-frame-options', 'DENY');
  const { pathname } = new URL(req.url, 'http://localhost');

  if (pathname === '/api/health') return send(res, 200, { ai: !!KEY, web: !!KEY && WEB });

  if (pathname === '/api/ask') {
    if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
    if (!KEY) return send(res, 503, { error: 'AI not configured' });
    // Cloud Run puts the client IP in X-Forwarded-For. Best-effort only.
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    if (limited(ip)) return send(res, 429, { error: 'rate_limited' });
    try {
      const b = JSON.parse(await readBody(req, 300e3));
      if (typeof b.prompt !== 'string' || !b.prompt.trim()) return send(res, 400, { error: 'prompt required' });
      return send(res, 200, { json: await gemini(b.prompt, !!b.web) });
    } catch (e) {
      console.error('ask failed:', e.message);
      return send(res, e.status || 500, { error: e.status === 429 ? 'rate_limited' : 'AI call failed' });
    }
  }

  serveStatic(req, res, pathname);
}).listen(PORT, () => console.log(`Shortlist on :${PORT} (AI ${KEY ? 'on, model ' + MODEL : 'off'})`));
