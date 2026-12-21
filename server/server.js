'use strict';
// Small business CRM: one Node process, JSON data file, no npm dependencies.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const crm = require('./crm');
const nodemailer = require('nodemailer');
const { documentPdf, parseImage } = require('./pdf');

const PORT = Number(process.env.PORT || 18792);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'crm.json');
const WEB_DIR = path.join(__dirname, '..', 'web');
const SESSION_DAYS = 30;
const MAX_BODY = 1024 * 1024;
const ATTACH_DIR = path.join(path.dirname(DATA_FILE), 'attachments');
const PHOTO_BODY = 9 * 1024 * 1024; // base64 of a 6 MB photo, plus JSON

// ---------- storage: whole-file JSON, written atomically ----------

function load() {
  const fresh = crm.newDb();
  if (!fs.existsSync(DATA_FILE)) return fresh;
  const stored = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  // Keep counters for collections added since the file was written (e.g. services).
  return { ...fresh, ...stored, seq: { ...fresh.seq, ...stored.seq } };
}

function save(db) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 });
  fs.renameSync(tmp, DATA_FILE);
}

// ---------- sign-in ----------

const failures = new Map(); // ip+user -> { count, until }

function checkThrottle(key) {
  const f = failures.get(key);
  if (f && f.until > Date.now()) throw new crm.HttpError(429, 'Too many failed sign-ins. Try again in 15 minutes.');
}

function recordFailure(key) {
  const f = failures.get(key) || { count: 0, until: 0 };
  f.count += 1;
  if (f.count >= 10) { f.until = Date.now() + 15 * 60000; f.count = 0; }
  failures.set(key, f);
}

function issueToken(db, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  for (const [k, s] of Object.entries(db.sessions)) if (s.expires < now) delete db.sessions[k];
  db.sessions[crm.tokenHash(token)] = { userId, expires: now + SESSION_DAYS * 86400000 };
  return token;
}

function userFromRequest(db, req) {
  const m = /^Bearer ([A-Za-z0-9_-]{20,})$/.exec(req.headers.authorization || '');
  if (!m) return null;
  const s = db.sessions[crm.tokenHash(m[1])];
  if (!s || s.expires < Date.now()) return null;
  return db.users.find(u => u.id === s.userId) || null;
}

// ---------- HTTP helpers ----------

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new crm.HttpError(413, 'Request too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new crm.HttpError(400, 'Body must be valid JSON')); }
    });
    req.on('error', reject);
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname.slice(1));
  const file = path.resolve(WEB_DIR, rel);
  if (!file.startsWith(WEB_DIR + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('Not found'); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

// ---------- routes ----------

const COLL_RE = new RegExp(`^(${crm.COLLECTION_NAMES.join('|')})$`);

async function api(req, res, url) {
  const p = url.pathname.replace(/\/+$/, '');
  const method = req.method;
  const db = load();
  let m;

  // Public: setup state, first-user setup, sign-in.
  if (p === '/api/status' && method === 'GET') {
    const { businessName, logo, accent } = crm.branding(db);
    return send(res, 200, { configured: db.users.length > 0, businessName, logo, accent });
  }
  if (p === '/api/setup' && method === 'POST') {
    if (db.users.length) throw new crm.HttpError(409, 'Already set up');
    const body = await readBody(req);
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!/^[A-Za-z0-9._-]{3,40}$/.test(username)) throw new crm.HttpError(400, 'Username: 3 to 40 letters, numbers, dots, dashes or underscores');
    if (password.length < 10) throw new crm.HttpError(400, 'Password must be at least 10 characters');
    const { salt, hash } = crm.hashPassword(password);
    db.users.push({ id: 1, username, salt, hash, createdAt: new Date().toISOString() });
    const token = issueToken(db, 1);
    save(db);
    return send(res, 201, { token, username });
  }
  if (p === '/api/login' && method === 'POST') {
    const body = await readBody(req);
    const username = typeof body.username === 'string' ? body.username.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    // Keyed on username alone: behind a Cloudflare tunnel every request shares one source address.
    const key = username.toLowerCase();
    checkThrottle(key);
    const user = db.users.find(u => u.username === username);
    if (!user || !crm.checkPassword(password, user)) {
      recordFailure(key);
      throw new crm.HttpError(401, 'Wrong username or password');
    }
    failures.delete(key);
    const token = issueToken(db, user.id);
    save(db);
    return send(res, 200, { token, username: user.username });
  }

  // Everything below needs a signed-in user.
  const user = userFromRequest(db, req);
  if (!user) throw new crm.HttpError(401, 'Sign in first');

  if (p === '/api/logout' && method === 'POST') {
    const token = req.headers.authorization.slice(7);
    delete db.sessions[crm.tokenHash(token)];
    save(db);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/me' && method === 'GET') return send(res, 200, { username: user.username });
  if (p === '/api/attachments' && method === 'GET') {
    const cid = url.searchParams.get('contactId');
    const list = db.attachments.filter(a => cid === null || a.contactId === Number(cid));
    return send(res, 200, list.slice().reverse());
  }
  if (p === '/api/attachments' && method === 'POST') {
    const a = crm.cleanAttachment(db, await readBody(req, PHOTO_BODY));
    const id = ++db.seq.attachments;
    fs.mkdirSync(ATTACH_DIR, { recursive: true });
    fs.writeFileSync(path.join(ATTACH_DIR, String(id)), a.bytes, { mode: 0o600 });
    const meta = { id, name: a.name, mime: a.mime, size: a.bytes.length, contactId: a.contactId, createdAt: new Date().toISOString() };
    db.attachments.push(meta);
    save(db);
    return send(res, 201, meta);
  }
  if ((m = /^\/api\/attachments\/(\d+)\/file$/.exec(p)) && method === 'GET') {
    const meta = db.attachments.find(x => x.id === Number(m[1]));
    const file = meta && path.join(ATTACH_DIR, String(meta.id));
    if (!meta || !fs.existsSync(file)) throw new crm.HttpError(404, 'Not found');
    res.writeHead(200, { 'Content-Type': meta.mime, 'Cache-Control': 'private, no-store' });
    return fs.createReadStream(file).pipe(res);
  }
  if ((m = /^\/api\/attachments\/(\d+)$/.exec(p)) && method === 'DELETE') {
    const idx = db.attachments.findIndex(x => x.id === Number(m[1]));
    if (idx < 0) throw new crm.HttpError(404, 'Not found');
    fs.rmSync(path.join(ATTACH_DIR, String(db.attachments[idx].id)), { force: true });
    db.attachments.splice(idx, 1);
    save(db);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/settings' && method === 'GET') return send(res, 200, { ...crm.branding(db), smtp: crm.smtpPublic(db) });
  if (p === '/api/settings' && method === 'PUT') {
    const body = await readBody(req);
    const prev = db.settings || {};
    db.settings = { ...prev, ...crm.cleanBranding(body), smtp: body.smtp === undefined ? prev.smtp : crm.cleanSmtp(body.smtp, prev.smtp) };
    save(db);
    return send(res, 200, { ...crm.branding(db), smtp: crm.smtpPublic(db) });
  }
  if ((m = /^\/api\/(quotes|invoices)\/(\d+)\/email$/.exec(p)) && method === 'POST') {
    const kind = m[1] === 'quotes' ? 'quote' : 'invoice';
    const rec = db[m[1]].find(r => r.id === Number(m[2]));
    if (!rec) throw new crm.HttpError(404, 'Not found');
    const smtp = (db.settings && db.settings.smtp) || null;
    if (!smtp) throw new crm.HttpError(409, 'Set up email in Settings first');
    const body = await readBody(req);
    const contact = db.contacts.find(c => c.id === rec.contactId) || null;
    const to = String(body.to || (contact && contact.email) || '').trim();
    if (!crm.EMAIL_RE.test(to)) throw new crm.HttpError(400, 'Enter the customer email address');
    if (kind === 'invoice' && rec.status === 'void') throw new crm.HttpError(409, 'Voided invoices cannot be emailed');
    const msg = crm.documentEmail(kind, rec, contact, crm.branding(db));
    try {
      const transport = nodemailer.createTransport({ host: smtp.host, port: smtp.port, secure: smtp.secure, auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined });
      await transport.sendMail({ from: smtp.from, to, subject: msg.subject, html: msg.html, text: msg.text });
    } catch (err) {
      throw new crm.HttpError(502, `Email could not be sent: ${err.message}`);
    }
    // A draft that has gone out becomes "sent", so it can take payments.
    if (rec.status === 'draft') rec.status = 'sent';
    rec.updatedAt = new Date().toISOString();
    save(db);
    return send(res, 200, { ok: true, to });
  }
  if (p === '/api/schema' && method === 'GET') return send(res, 200, { collections: crm.COLLECTIONS });
  if (p === '/api/dashboard' && method === 'GET') return send(res, 200, crm.dashboard(db));
  if ((m = /^\/api\/export\/([a-z]+)$/.exec(p)) && method === 'GET') {
    const from = url.searchParams.get('from') || '0000-01-01';
    const to = url.searchParams.get('to') || '9999-12-31';
    const day = /^\d{4}-\d{2}-\d{2}$/;
    if (!day.test(from) || !day.test(to) || from > to) throw new crm.HttpError(400, 'Give from and to dates (YYYY-MM-DD), from on or before to');
    const csv = crm.exportCsv(db, m[1], from, to);
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${m[1]}-${from}-to-${to}.csv"`, 'Cache-Control': 'no-store' });
    return res.end(csv);
  }
  if ((m = /^\/api\/(quotes|invoices)\/(\d+)\/pdf$/.exec(p)) && method === 'GET') {
    const rec = db[m[1]].find(r => r.id === Number(m[2]));
    if (!rec) throw new crm.HttpError(404, 'Not found');
    const biz = crm.branding(db);
    const contact = db.contacts.find(c => c.id === rec.contactId) || null;
    const isQuote = m[1] === 'quotes';
    const paidCents = isQuote ? undefined : (rec.payments || []).reduce((s, x) => s + x.amountCents, 0);
    const pdf = documentPdf({
      title: isQuote ? 'QUOTE' : 'INVOICE', number: rec.number, issueDate: rec.issueDate,
      dueLabel: isQuote ? 'Valid until' : 'Due', due: isQuote ? rec.validUntil : rec.dueDate,
      biz, contact, lines: rec.lines, taxRate: rec.taxRate, totals: crm.totals(rec.lines, rec.taxRate),
      paidCents, notes: rec.notes,
      // Your uploaded logo if it is PNG or JPEG; otherwise the Hearthside icon. SVG and WebP are not printed.
      logo: parseImage(biz.logo || fs.readFileSync(path.join(WEB_DIR, 'icon-512.png'))),
    });
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${rec.number}.pdf"`, 'Cache-Control': 'no-store' });
    return res.end(pdf);
  }
  if (p === '/api/pipeline' && method === 'GET') return send(res, 200, crm.pipeline(db, crm.today()));
  if (p === '/api/reports/pl' && method === 'GET') {
    const from = url.searchParams.get('from') || '';
    const to = url.searchParams.get('to') || '';
    const day = /^\d{4}-\d{2}-\d{2}$/;
    if (!day.test(from) || !day.test(to) || from > to) throw new crm.HttpError(400, 'Give from and to dates (YYYY-MM-DD), from on or before to');
    return send(res, 200, crm.plStatement(db, from, to));
  }
  if (p === '/api/reports/profit' && method === 'GET') {
    const year = Number(url.searchParams.get('year') || new Date().getFullYear());
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new crm.HttpError(400, 'Year must be between 2000 and 2100');
    return send(res, 200, crm.profitReport(db, year));
  }

  if ((m = /^\/api\/quotes\/(\d+)\/convert$/.exec(p)) && method === 'POST') {
    const inv = crm.quoteToInvoice(db, Number(m[1]));
    save(db);
    return send(res, 201, crm.decorate('invoices', inv, crm.today()));
  }
  if ((m = /^\/api\/invoices\/(\d+)\/payments$/.exec(p)) && method === 'POST') {
    const inv = crm.recordPayment(db, Number(m[1]), await readBody(req));
    save(db);
    return send(res, 201, inv);
  }

  if ((m = /^\/api\/([a-z]+)(?:\/(\d+))?$/.exec(p))) {
    const [, coll, rawId] = m;
    if (!COLL_RE.test(coll)) throw new crm.HttpError(404, 'Unknown resource');
    const id = rawId === undefined ? null : Number(rawId);
    if (id === null) {
      if (method === 'GET') return send(res, 200, crm.listRecords(db, coll, url.searchParams.get('q')));
      if (method === 'POST') {
        const rec = crm.createRecord(db, coll, await readBody(req));
        save(db);
        return send(res, 201, crm.decorate(coll, rec, crm.today()));
      }
    } else {
      if (method === 'GET') {
        const rec = db[coll].find(r => r.id === id);
        if (!rec) throw new crm.HttpError(404, 'Not found');
        return send(res, 200, crm.decorate(coll, rec, crm.today()));
      }
      if (method === 'PUT') {
        const rec = crm.updateRecord(db, coll, id, await readBody(req));
        save(db);
        return send(res, 200, crm.decorate(coll, rec, crm.today()));
      }
      if (method === 'DELETE') {
        crm.deleteRecord(db, coll, id);
        save(db);
        return send(res, 200, { ok: true });
      }
    }
  }
  throw new crm.HttpError(404, 'Not found');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://local');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self'; img-src 'self' data:; frame-ancestors 'none'");
  try {
    if (url.pathname.startsWith('/api/') || url.pathname === '/api') return await api(req, res, url);
    if (req.method !== 'GET') { res.writeHead(405); return res.end(); }
    return serveStatic(req, res, url.pathname);
  } catch (err) {
    if (err instanceof crm.HttpError) return send(res, err.status, { error: err.message });
    console.error(err);
    return send(res, 500, { error: 'Something went wrong' });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => console.log(`CRM listening on ${HOST}:${PORT}, data in ${DATA_FILE}`));
}

module.exports = { server, load, save };
