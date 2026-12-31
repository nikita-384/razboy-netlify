// ОТРЫВ on a VPS: one Node process serves the static client and the game API, backed by PostgreSQL.
// Run behind Caddy (HTTPS); it listens on 127.0.0.1 only. Configure with environment variables:
//   DATABASE_URL  postgresql://user:password@127.0.0.1/otryv   (required)
//   PORT          default 3000
//   HOST          default 127.0.0.1
import http from 'node:http';
import {readFile, readdir, stat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import pg from 'pg';
import {command} from './rooms.mjs';
import {adapter} from './adapter.mjs';
import {cleanup} from './cleanup.mjs';
import {eventsCommand, setBotControl, TOKEN} from './events.mjs';
import {createBot} from './bot.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const PUBLIC = path.join(ROOT, 'public');
const MIGRATIONS = path.join(ROOT, 'netlify', 'database', 'migrations');
const ACTIONS = new Set(['places','admin','health','state','create','join','ready','remove-absent','start','position-enable','position-stop','position','catch','voice','leave','events','event-create','event-update','event-people','bot-token']);
const EVENTS = new Set(['events','event-create','event-update','event-people','bot-token']);
const NO_DB = new Set(['places', 'admin']);
const MAX_BODY = 8192, MAX_VOICE_BODY = 420000;
const CLEANUP_EVERY = 5 * 60 * 1000;

// Per-IP request limits (fixed windows). Generous enough for a whole game behind one mobile operator IP.
const LIMITS = {'event-create': [20, 10 * 60000], 'event-update': [60, 10 * 60000], 'event-people': [60, 10 * 60000], 'bot-token': [10, 10 * 60000], places: [30, 10 * 60000], admin: [10, 10 * 60000], create: [10, 10 * 60000], join: [60, 10 * 60000], voice: [120, 60000], catch: [60, 60000], '*': [3000, 60000]};
const hits = new Map();
function clientIp(req) {
  // Caddy is the only client of this port and sets X-Forwarded-For to the real address (last entry).
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',').pop().trim();
  return fwd || req.socket.remoteAddress || '?';
}
function limited(req, action) {
  const ip = clientIp(req), now = Date.now();
  for (const key of [action, '*']) {
    const rule = LIMITS[key]; if (!rule) continue;
    const id = ip + '|' + key; let h = hits.get(id);
    if (!h || h.reset <= now) { h = {n: 0, reset: now + rule[1]}; hits.set(id, h); }
    if (++h.n > rule[0]) return Math.ceil((h.reset - now) / 1000);
  }
  return 0;
}
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (h.reset <= now) hits.delete(k); }, 60000).unref();

// Same security headers as netlify.toml.
const SECURITY = {
  'Permissions-Policy': 'geolocation=(self), camera=(), microphone=(self), payment=(), usb=(), bluetooth=()',
  'Strict-Transport-Security': 'max-age=31536000',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://tile.openstreetmap.org; connect-src 'self'; media-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
};
const TYPES = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.webp':'image/webp','.ico':'image/x-icon','.woff2':'font/woff2','.txt':'text/plain; charset=utf-8','.json':'application/json'};

if (!process.env.DATABASE_URL) { console.error('OTRYV: DATABASE_URL is not set'); process.exit(1); }
const pool = new pg.Pool({connectionString: process.env.DATABASE_URL, max: 10});
pool.on('error', () => console.error('OTRYV: idle database connection failed'));

// Apply netlify/database/migrations/*.sql once each, in name order.
export async function migrate() {
  const client = await pool.connect();
  try {
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map(r => r.name));
    for (const name of (await readdir(MIGRATIONS)).filter(f => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      const sql = await readFile(path.join(MIGRATIONS, name), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(name) VALUES($1)', [name]);
        await client.query('COMMIT');
        console.log('OTRYV: migration applied', name);
      } catch (e) { await client.query('ROLLBACK'); throw new Error(`migration ${name} failed: ${e.message}`); }
    }
  } finally { client.release(); }
}

async function api(req, res, action) {
  const wait = limited(req, action);
  if (wait) { req.resume(); return send(res, 429, {'Content-Type':'application/json; charset=utf-8','Retry-After':String(wait),'Cache-Control':'no-store',...SECURITY}, JSON.stringify({error:`Слишком много запросов. Подождите ${wait} с.`})); }
  if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, {'Content-Type':'application/json; charset=utf-8',...SECURITY}, JSON.stringify({error:'Метод не поддерживается.'}));
  if (req.method === 'POST') {
    let size = 0; const chunks = [];
    for await (const c of req) { size += c.length; if (size > (action === 'voice' ? MAX_VOICE_BODY : MAX_BODY)) { req.resume(); return send(res, 413, {'Content-Type':'application/json; charset=utf-8',...SECURITY}, JSON.stringify({error:'Запрос слишком большой.'})); } chunks.push(c); }
    req.body = Buffer.concat(chunks);
  }
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
  // Caddy terminates HTTPS; the game requires an https URL and checks Origin against it.
  const request = new Request(`https://${req.headers.host}${req.url}`, {method: req.method, headers, body: req.method === 'POST' ? req.body : undefined});
  if (NO_DB.has(action)) {
    try { const result = await command(request, null); return send(res, result.status, Object.fromEntries(result.headers), Buffer.from(await result.arrayBuffer())); }
    catch { return send(res, 503, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...SECURITY}, JSON.stringify({error:'Временно не удалось обработать запрос.'})); }
  }
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout = '8000ms'");
    const result = await (EVENTS.has(action) ? eventsCommand : command)(request, adapter(client));
    await client.query('COMMIT');
    send(res, result.status, Object.fromEntries(result.headers), Buffer.from(await result.arrayBuffer()));
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error('OTRYV: database/API failure');
    send(res, 503, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...SECURITY}, JSON.stringify({error:'Временно не удалось обработать запрос. Попробуйте ещё раз.'}));
  } finally { client?.release(); }
}

async function file(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, {...SECURITY}, '');
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return send(res, 400, {...SECURITY}, ''); }
  if (rel === '/') rel = '/index.html';
  else if (rel === '/play') rel = '/play.html';
  else if (rel === '/games') rel = '/games.html';
  const full = path.resolve(PUBLIC, '.' + rel);
  if (!full.startsWith(PUBLIC + path.sep)) return send(res, 404, {...SECURITY}, '');
  try {
    if (!(await stat(full)).isFile()) throw new Error();
    const body = await readFile(full);
    const long = rel.startsWith('/fonts/') || rel.startsWith('/vendor/');
    send(res, 200, {...SECURITY, 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream',
      'Cache-Control': rel === '/index.html' || rel === '/play.html' || rel === '/games.html' ? 'no-store' : long ? 'public, max-age=604800' : 'public, max-age=0, must-revalidate'}, req.method === 'HEAD' ? '' : body);
  } catch { send(res, 404, {...SECURITY, 'Content-Type':'text/plain; charset=utf-8'}, 'Not found'); }
}

function send(res, status, headers, body) { if (!res.headersSent) { res.writeHead(status, headers); res.end(body); } }

const server = http.createServer({connectionsCheckingInterval: 2000, headersTimeout: 10000, requestTimeout: 20000}, (req, res) => {
  const {pathname} = new URL(req.url, 'http://local');
  const m = pathname.match(/^\/api\/([a-z-]+)$/);
  if (m && ACTIONS.has(m[1])) return void api(req, res, m[1]);
  if (pathname.startsWith('/api/')) return send(res, 404, {'Content-Type':'application/json; charset=utf-8',...SECURITY}, JSON.stringify({error:'Действие не найдено.'}));
  void file(req, res, pathname);
});

// One transaction for the bot's reads and writes.
async function withDb(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN'); await client.query("SET LOCAL statement_timeout = '8000ms'");
    const out = await fn(adapter(client)); await client.query('COMMIT'); return out;
  } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; } finally { client.release(); }
}

async function runCleanup() {
  const client = await pool.connect().catch(() => null);
  if (!client) return console.error('OTRYV: cleanup could not connect');
  try { await cleanup(client); } catch { console.error('OTRYV: cleanup failed'); } finally { client.release(); }
}

if (process.argv.includes('--migrate-only')) {
  await migrate(); await pool.end();
} else {
  await migrate();
  const port = Number(process.env.PORT || 3000), host = process.env.HOST || '127.0.0.1';
  // Slow-client protection: drop connections that send headers or bodies too slowly.
  server.keepAliveTimeout = 5000; server.maxRequestsPerSocket = 1000; server.maxHeadersCount = 60;
  server.listen(port, host, () => console.log(`OTRYV: listening on http://${host}:${port}`));
  const timer = setInterval(runCleanup, CLEANUP_EVERY);
  // The sign-up bot runs once a token is set: on the /games organiser panel (stored in the database)
  // or as TELEGRAM_BOT_TOKEN in /etc/otryv.env.
  let bot = null;
  const startBot = token => {
    bot?.stop();
    bot = createBot({token, withDb});
    bot.start().catch(e => console.error('OTRYV bot: could not start', e.message));
  };
  setBotControl({
    async check(token) {
      const res = await fetch(`https://api.telegram.org/bot${token}/getMe`, {signal: AbortSignal.timeout(10000)});
      const data = await res.json();
      if (!data.ok) throw new Error('rejected');
      return data.result.username;
    },
    start: startBot,
  });
  const saved = await withDb(db => db.prepare('SELECT value FROM settings WHERE name=?').bind('telegram_bot_token').first()).catch(() => null);
  const token = saved && TOKEN.test(saved.value) ? saved.value : process.env.TELEGRAM_BOT_TOKEN;
  if (token) startBot(token);
  const stop = () => { clearInterval(timer); bot?.stop(); server.close(() => pool.end().then(() => process.exit(0))); setTimeout(() => process.exit(0), 5000).unref(); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
