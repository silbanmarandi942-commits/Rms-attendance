'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const PORT = process.env.PORT || 3000;
// Owner login. Stays on the server and is never sent to the browser. Keep this project private.
const ADMIN_EMAIL = 'tsanideval@gmail.com';
const ADMIN_PIN = '990597';
const ADMIN_READY = true;
const DAY = 86400000;

const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const rand = () => crypto.randomBytes(32).toString('hex');
const same = (a, b) => crypto.timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)));
const hashPw = (pw, salt = crypto.randomBytes(16).toString('hex')) =>
  salt + ':' + crypto.scryptSync(pw, salt, 64).toString('hex');
const checkPw = (pw, stored) => same(hashPw(pw, stored.split(':')[0]), stored);

/* ---------- Storage: Postgres if DATABASE_URL is set, else a local file ---------- */
const EMPTY = () => ({ users: [], entries: [], sessions: {}, fails: {} });
let tx; // tx(fn): run fn(state), save changes only if fn does not throw

async function initStore() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    pool.on('error', e => console.error('Database:', e.message));
    await pool.query('CREATE TABLE IF NOT EXISTS rms_state (id int PRIMARY KEY, data jsonb NOT NULL)');
    await pool.query('INSERT INTO rms_state VALUES (1, $1) ON CONFLICT DO NOTHING', [JSON.stringify(EMPTY())]);
    tx = async fn => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const { rows } = await c.query('SELECT data FROM rms_state WHERE id=1 FOR UPDATE');
        const state = rows[0].data;
        const out = fn(state);
        await c.query('UPDATE rms_state SET data=$1 WHERE id=1', [JSON.stringify(state)]);
        await c.query('COMMIT');
        return out;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {});
        throw e;
      } finally { c.release(); }
    };
    console.log('Storage: PostgreSQL');
  } else {
    if (process.env.REPLIT_DEPLOYMENT) throw new Error('Add a Replit database first (DATABASE_URL missing).');
    const file = path.join(__dirname, 'data.json');
    let state = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : EMPTY();
    tx = async fn => {
      const copy = structuredClone(state);
      const out = fn(copy);
      fs.writeFileSync(file + '.tmp', JSON.stringify(copy));
      fs.renameSync(file + '.tmp', file);
      state = copy;
      return out;
    };
    console.log('Storage: data.json (testing only)');
  }
}

/* ---------- Helpers ---------- */
class Err extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }
const need = (cond, msg, status) => { if (!cond) throw new Err(msg, status); };
const str = (v, max = 100) => String(v ?? '').trim().slice(0, max);
const strong = p => typeof p === 'string' && p.length >= 8 && p.length <= 100 &&
  /[A-Z]/.test(p) && /[a-z]/.test(p) && /\d/.test(p) && /[^A-Za-z0-9]/.test(p);
const PW_MSG = 'Password needs 8+ characters with uppercase, lowercase, number and special character.';

function parseRate(v) {
  const s = String(v ?? '').trim();
  need(/^\d{1,5}(\.\d{1,2})?$/.test(s) && Number(s) > 0, 'Enter a rate above 0 with up to 2 decimals, e.g. 58.33');
  return Number(s);
}
function stamp(date, time) {
  need(/^\d{4}-\d{2}-\d{2}$/.test(date) && /^([01]\d|2[0-3]):[0-5]\d$/.test(time), 'Enter valid dates and times.');
  const t = Date.parse(`${date}T${time}:00Z`);
  need(!isNaN(t) && new Date(t).toISOString().startsWith(date), 'Invalid date.');
  return t;
}
// Whole paise and whole minutes, so there is no floating-point drift
const pay = (minutes, rate) => Math.round(minutes * Math.round(rate * 100) / 60) / 100;

const publicUser = u => ({ id: u.id, empId: u.empId, name: u.name, email: u.email, status: u.status, rate: u.rate });

function summary(entries) {
  const present = entries.filter(e => e.status === 'Present');
  return {
    presentDays: new Set(present.map(e => e.userId + e.inDate)).size,
    absentDays: entries.filter(e => e.status === 'Absent').length,
    hours: present.reduce((a, e) => a + e.minutes, 0) / 60,
    earnings: present.reduce((a, e) => a + Math.round(e.earnings * 100), 0) / 100
  };
}

/* ---------- Brute-force protection ---------- */
function checkLock(db, key) {
  const f = db.fails[key];
  need(!f || f.until < Date.now(), 'Too many wrong attempts. Try again in 15 minutes.', 429);
}
function fail(db, key) {
  const f = db.fails[key] || { n: 0, until: 0 };
  f.n++;
  if (f.n >= 5) { f.n = 0; f.until = Date.now() + 15 * 60000; }
  db.fails[key] = f;
}

function newSession(db, data, ttl) {
  const now = Date.now();
  for (const k in db.sessions) if (db.sessions[k].exp < now) delete db.sessions[k];
  const token = rand();
  db.sessions[sha(token)] = { ...data, exp: now + ttl };
  return token;
}
const adminMark = () => sha(ADMIN_EMAIL + '|' + ADMIN_PIN);
const dropSessions = (db, userId) => {
  for (const k in db.sessions) if (db.sessions[k].userId === userId) delete db.sessions[k];
};

function auth(db, token, role) {
  const s = db.sessions[sha(token || '')];
  need(s && s.exp > Date.now(), 'Please log in again.', 401);
  if (s.role === 'admin') {
    // Changing the admin email or PIN instantly ends old admin sessions
    need(ADMIN_READY && s.mark === adminMark(), 'Please log in again.', 401);
    need(role !== 'employee', 'Employee account required.', 403);
    return { role: 'admin' };
  }
  need(role !== 'admin', 'Admin access denied.', 403);
  const user = db.users.find(u => u.id === s.userId);
  need(user && user.status === 'approved', 'Please log in again.', 401);
  return { role: 'employee', user };
}

/* ---------- API ---------- */
const api = {
  'POST register': (db, { body }) => {
    const empId = str(body.empId, 20).toUpperCase(), name = str(body.name, 60), email = str(body.email).toLowerCase();
    need(body.role !== 'admin',
      'Admin accounts cannot be registered. The owner signs in on the Admin tab.', 403);
    need(/^[A-Z0-9_-]{2,20}$/.test(empId), 'Employee ID: 2-20 letters, numbers, - or _');
    need(name.length >= 2, 'Enter your full name.');
    need(/^\S+@\S+\.\S+$/.test(email), 'Enter a valid email.');
    need(strong(body.password), PW_MSG);
    need(!db.users.some(u => u.empId === empId || u.email === email), 'That Employee ID or email is already registered.');
    need(db.users.length < 500, 'Registration limit reached.');
    db.users.push({ id: crypto.randomUUID(), empId, name, email, pw: hashPw(body.password), status: 'pending', rate: null });
    return { message: 'Registered. You can log in after the admin approves you.' };
  },

  'POST login': (db, { body }) => {
    const login = str(body.login).toLowerCase();
    const u = db.users.find(x => x.email === login || x.empId.toLowerCase() === login);
    const key = 'emp:' + (u ? u.id : 'unknown');
    checkLock(db, key);
    if (!u || !checkPw(String(body.password || '').slice(0, 100), u.pw)) {
      fail(db, key);
      return { status: 401, error: 'Wrong ID/email or password.' };
    }
    delete db.fails[key];
    need(u.status === 'approved', u.status === 'pending' ? 'Waiting for admin approval.' : 'Account disabled.', 403);
    return { token: newSession(db, { role: 'employee', userId: u.id }, 30 * DAY), role: 'employee' };
  },

  'POST admin-login': (db, { body }) => {
    need(ADMIN_READY, 'Admin is not set up. ', 503);
    checkLock(db, 'admin');
    const okEmail = same(str(body.email).toLowerCase(), ADMIN_EMAIL);
    const okPin = same(str(body.pin, 12), ADMIN_PIN);
    if (!okEmail || !okPin) {
      fail(db, 'admin');
      return { status: 401, error: 'Admin access denied.' };
    }
    delete db.fails.admin;
    return { token: newSession(db, { role: 'admin', mark: adminMark() }, 7 * DAY), role: 'admin' };
  },

  'POST logout': (db, { token }) => { delete db.sessions[sha(token || '')]; return {}; },

  'POST reset-password': (db, { body }) => {
    const email = str(body.email).toLowerCase();
    const u = db.users.find(x => x.email === email);
    const key = 'otp:' + (u ? u.id : 'unknown');
    checkLock(db, key);
    need(strong(body.password), PW_MSG);
    if (!u || !u.otp || u.otp.exp < Date.now() || !same(u.otp.hash, sha(str(body.otp, 6)))) {
      fail(db, key);
      return { status: 400, error: 'Wrong or expired OTP.' };
    }
    u.pw = hashPw(body.password);
    delete u.otp; delete db.fails[key]; delete db.fails['emp:' + u.id];
    dropSessions(db, u.id);
    return { message: 'Password changed. Please log in.' };
  },

  'GET me': (db, { token }) => {
    const a = auth(db, token);
    if (a.role === 'admin') return { role: 'admin' };
    const entries = db.entries.filter(e => e.userId === a.user.id).sort((x, y) => y.inDate.localeCompare(x.inDate));
    return { role: 'employee', user: publicUser(a.user), entries, summary: summary(entries) };
  },

  'POST change-password': (db, { token, body }) => {
    const { user } = auth(db, token, 'employee');
    const key = 'chg:' + user.id;
    checkLock(db, key);
    need(strong(body.password), PW_MSG);
    if (!checkPw(String(body.current || '').slice(0, 100), user.pw)) {
      fail(db, key);
      return { status: 400, error: 'Current password is wrong.' };
    }
    user.pw = hashPw(body.password);
    dropSessions(db, user.id);
    return { message: 'Password changed. Please log in again.' };
  },

  'POST entry': (db, { token, body }) => {
    const { user } = auth(db, token, 'employee');
    const status = body.status === 'Absent' ? 'Absent' : 'Present';
    const inDate = str(body.inDate, 10);
    const mine = db.entries.filter(e => e.userId === user.id);
    const e = { id: crypto.randomUUID(), userId: user.id, status, inDate,
      inTime: '', outDate: '', outTime: '', minutes: 0, rate: 0, earnings: 0 };
    stamp(inDate, '00:00');
    need(Date.parse(inDate) <= Date.now() + DAY, 'Future dates are not allowed.');
    if (status === 'Absent') {
      need(!mine.some(x => x.inDate === inDate), 'That date already has an entry.');
    } else {
      e.inTime = str(body.inTime, 5); e.outDate = str(body.outDate, 10); e.outTime = str(body.outTime, 5);
      const start = stamp(inDate, e.inTime), end = stamp(e.outDate, e.outTime);
      e.minutes = (end - start) / 60000;
      need(e.minutes > 0, 'Out date/time must be after In date/time.');
      need(e.minutes <= 24 * 60, 'A shift cannot be longer than 24 hours.');
      need(!mine.some(x => x.inDate === inDate && x.status === 'Absent'), 'That date is marked Absent.');
      need(!mine.some(x => x.status === 'Present' &&
        start < stamp(x.outDate, x.outTime) && end > stamp(x.inDate, x.inTime)), 'This overlaps an existing shift.');
      e.rate = user.rate ?? parseRate(body.rate); // admin-set rate always wins
      e.earnings = pay(e.minutes, e.rate);
    }
    db.entries.push(e);
    return { message: 'Saved.' };
  },

  'GET admin/data': (db, { token, query }) => {
    auth(db, token, 'admin');
    const emp = query.get('emp'), from = query.get('from'), to = query.get('to');
    const byId = new Map(db.users.map(u => [u.id, u]));
    const entries = db.entries
      .filter(e => (!emp || e.userId === emp) && (!from || e.inDate >= from) && (!to || e.inDate <= to))
      .map(e => ({ ...e, empId: byId.get(e.userId).empId, name: byId.get(e.userId).name }))
      .sort((x, y) => y.inDate.localeCompare(x.inDate));
    return {
      users: db.users.map(u => ({ ...publicUser(u), summary: summary(entries.filter(e => e.userId === u.id)) })),
      entries, summary: summary(entries)
    };
  },

  'POST admin/user': (db, { token, body }) => {
    auth(db, token, 'admin');
    const u = db.users.find(x => x.id === body.id);
    need(u, 'Employee not found.', 404);
    if (body.action === 'approve') u.status = 'approved';
    else if (body.action === 'disable') { u.status = 'disabled'; dropSessions(db, u.id); }
    else if (body.action === 'rate') u.rate = body.rate === '' ? null : parseRate(body.rate);
    else if (body.action === 'otp') {
      const otp = String(crypto.randomInt(100000, 1000000));
      u.otp = { hash: sha(otp), exp: Date.now() + 10 * 60000 };
      return { otp };
    } else throw new Err('Unknown action.');
    return {};
  },

  'POST admin/entry': (db, { token, body }) => {
    auth(db, token, 'admin');
    const i = db.entries.findIndex(x => x.id === body.id);
    need(i >= 0, 'Entry not found.', 404);
    const e = db.entries[i];
    if (body.action === 'delete') db.entries.splice(i, 1);
    else {
      need(e.status === 'Present', 'Absent days have no rate.');
      e.rate = parseRate(body.rate);
      e.earnings = pay(e.minutes, e.rate);
    }
    return {};
  }
};

/* ---------- Icons are generated here, so there are no image files to upload ---------- */
function icon(size) {
  const crc = buf => {
    let c = ~0;
    for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
    return ~c >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const len = Buffer.alloc(4), sum = Buffer.alloc(4);
    len.writeUInt32BE(data.length); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const raw = Buffer.alloc((size * 3 + 1) * size);
  const seg = (px, py, ax, ay, bx, by) => {
    const t = Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2)));
    return Math.hypot(px - ax - t * (bx - ax), py - ay - t * (by - ay));
  };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    const half = v < 0.5 ? 0.27 : 0.27 * Math.sqrt(Math.max(0, 1 - ((v - 0.5) / 0.31) ** 2));
    let c = [15, 23, 42];
    if (v > 0.2 && v < 0.81 && Math.abs(u - 0.5) < half) c = [37, 99, 235];
    if (Math.min(seg(u, v, 0.38, 0.47, 0.47, 0.57), seg(u, v, 0.47, 0.57, 0.64, 0.37)) < 0.035) c = [255, 255, 255];
    raw.set(c, y * (size * 3 + 1) + 1 + x * 3);
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0); head.writeUInt32BE(size, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const ICONS = { '/icon-192.png': icon(192), '/icon-512.png': icon(512) };

/* ---------- HTTP server ---------- */
const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
  '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
// Fail at startup, with a clear message, if a file was not uploaded into public/
for (const f of ['index.html', 'styles.css', 'app.js', 'sw.js', 'manifest.json']) {
  if (!fs.existsSync(path.join(PUBLIC, f))) { console.error('Missing file: public/' + f); process.exit(1); }
}
function send(res, status, body, type = 'application/json') {
  res.writeHead(status, {
    'Content-Type': type + (/png/.test(type) ? '' : '; charset=utf-8'),
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'"
  });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) {
      const handler = api[`${req.method} ${url.pathname.slice(5)}`];
      need(handler, 'Not found.', 404);
      let raw = '';
      for await (const part of req) { raw += part; need(raw.length < 10000, 'Request too large.', 413); }
      let body = {};
      if (raw) { try { body = JSON.parse(raw) || {}; } catch { throw new Err('Bad request.'); } }
      const token = (req.headers.authorization || '').replace('Bearer ', '');
      const out = await tx(db => handler(db, { body, token, query: url.searchParams }));
      return send(res, out.error ? out.status : 200, JSON.stringify(out.error ? { error: out.error } : out));
    }
    if (ICONS[url.pathname]) return send(res, 200, ICONS[url.pathname], 'image/png');
    if (url.pathname === '/.well-known/assetlinks.json')
      return send(res, 200, process.env.ASSETLINKS || '[]');
    if (url.pathname === '/favicon.ico') return send(res, 200, ICONS['/icon-192.png'], 'image/png');
    let name;
    try { name = decodeURIComponent(url.pathname); } catch { throw new Err('Bad request.'); }
    const file = path.join(PUBLIC, name === '/' ? 'index.html' : name);
    const type = TYPES[path.extname(file)];
    // Only known file types inside public/ are ever served
    if (!file.startsWith(PUBLIC + path.sep) || !type || !fs.existsSync(file)) return send(res, 404, 'Not found', 'text/plain');
    send(res, 200, fs.readFileSync(file), type);
  } catch (e) {
    if (!e.status) console.error(e);
    send(res, e.status || 500, JSON.stringify({ error: e.status ? e.message : 'Server error.' }));
  }
});

initStore().then(() => server.listen(PORT, '0.0.0.0', () => {
  console.log('RMS Attendance running on port ' + PORT);
})).catch(e => { console.error(e.message); process.exit(1); });
