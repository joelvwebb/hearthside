'use strict';
// Small business CRM: one Node process, an encrypted JSON data file, nodemailer for email. No other npm dependencies.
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
// The encryption key sits in its own folder beside the data folder, so copying the data folder alone is not enough.
const KEY_FILE = process.env.KEY_FILE || path.join(path.dirname(DATA_FILE), '..', 'keys', 'crm.key');
const WEB_DIR = path.join(__dirname, '..', 'web');
const APP_VERSION = require('../package.json').version;
const SESSION_DAYS = 30;
const MAX_BODY = 1024 * 1024;
const MAX_RESTORE = 100 * 1024 * 1024;
const ATTACH_DIR = path.join(path.dirname(DATA_FILE), 'attachments');
const PHOTO_BODY = 9 * 1024 * 1024; // base64 of a 6 MB photo, plus JSON

// ---------- encryption: AES-256-GCM, key in KEY_FILE ----------

function readKey() {
  if (!fs.existsSync(KEY_FILE)) return null;
  const key = Buffer.from(fs.readFileSync(KEY_FILE, 'utf8').trim(), 'base64');
  if (key.length !== 32) throw new Error(`The key file at ${KEY_FILE} is not valid`);
  return key;
}

function makeKey() {
  fs.mkdirSync(path.dirname(KEY_FILE), { recursive: true, mode: 0o700 });
  const key = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, `${key.toString('base64')}\n`, { mode: 0o600, flag: 'wx' });
  return key;
}

// Stored as { v, iv, tag, data }. A file from before encryption is plain JSON and is still read.
function decodeStored(buf, key) {
  const obj = JSON.parse(buf.toString('utf8'));
  if (!obj || obj.v !== 1) return obj;
  if (!key) throw new Error(`Encrypted data needs its key file at ${KEY_FILE}`);
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(obj.iv, 'base64'));
  d.setAuthTag(Buffer.from(obj.tag, 'base64'));
  let plain;
  try { plain = Buffer.concat([d.update(Buffer.from(obj.data, 'base64')), d.final()]); }
  catch { throw new Error('The data could not be decrypted: this key file does not match'); }
  return JSON.parse(plain.toString('utf8'));
}

function encodeStored(db, key) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([c.update(JSON.stringify(db)), c.final()]);
  return JSON.stringify({ v: 1, iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), data: data.toString('base64') });
}

// ---------- storage: written atomically ----------

// Older data files have users without a role; they were the owner.
function normalise(stored) {
  const fresh = crm.newDb();
  const users = (stored.users || []).map(u => ({ role: 'owner', ...u }));
  return { ...fresh, ...stored, users, seq: { ...fresh.seq, ...stored.seq } };
}

function load() {
  if (!fs.existsSync(DATA_FILE)) return crm.newDb();
  return normalise(decodeStored(fs.readFileSync(DATA_FILE), readKey()));
}

function save(db) {
  const key = readKey() || makeKey();
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmp, encodeStored(db, key), { mode: 0o600 });
  fs.renameSync(tmp, DATA_FILE);
}

// ---------- sign-in ----------

const failures = new Map(); // username -> { count, until }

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

function cleanUsername(v) {
  const username = typeof v === 'string' ? v.trim() : '';
  if (!/^[A-Za-z0-9._-]{3,40}$/.test(username)) throw new crm.HttpError(400, 'Username: 3 to 40 letters, numbers, dots, dashes or underscores');
  return username;
}

function setPassword(user, password) {
  if (typeof password !== 'string' || password.length < 10) throw new crm.HttpError(400, 'Password must be at least 10 characters');
  Object.assign(user, crm.hashPassword(password));
}

function cleanRole(v) {
  if (!crm.ROLES.includes(v)) throw new crm.HttpError(400, 'Role must be owner, office or field');
  return v;
}

const publicUser = u => ({ id: u.id, username: u.username, role: u.role, contactId: u.contactId ?? null, createdAt: u.createdAt });

// A customer login must point at one customer contact; other roles point at none.
function cleanContact(db, role, v) {
  if (role !== 'customer') return null;
  if (!Number.isSafeInteger(v) || !db.contacts.some(c => c.id === v)) throw new crm.HttpError(400, 'Choose the customer this login is for');
  return v;
}

// Records a customer's signature on a quote: marks it accepted and keeps the signed PDF in Scans.
function signQuote(db, id, input) {
  const sig = crm.cleanSignature(input);
  const image = parseImage(sig.png);
  if (!image) throw new crm.HttpError(400, 'Draw the signature first');
  const now = new Date().toISOString();
  const q = crm.markSigned(db, id, sig.name, now);
  const bytes = documentBytes(db, 'quotes', q, { signature: { name: sig.name, date: now.slice(0, 10), image } });
  q.signedAttachmentId = addAttachment(db, { name: `${q.number} signed.pdf`, mime: 'application/pdf', bytes, contactId: q.contactId }).id;
  return q;
}

// A record the signed-in customer may see: its own, and not a draft (or, for invoices, anything but sent).
// Quick view link: whoever holds the random token sees the sent document as a PDF, with no sign-in.
const VIEWABLE = { quotes: r => r.status !== 'draft', invoices: r => r.status !== 'draft' && r.status !== 'void' };
function viewDocument(res, token) {
  const db = load();
  const hit = Object.keys(VIEWABLE).map(coll => ({ coll, rec: db[coll].find(r => r.viewToken && r.viewToken === token) }))
    .find(x => x.rec && VIEWABLE[x.coll](x.rec));
  if (!hit) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
  res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${hit.rec.number}.pdf"`, 'Cache-Control': 'no-store' });
  res.end(documentBytes(db, hit.coll, hit.rec));
}

function ownDocument(db, user, coll, id) {
  const rec = db[coll].find(r => r.id === id && r.contactId === user.contactId);
  const visible = coll === 'quotes' ? rec && rec.status !== 'draft' : rec && rec.status === 'sent';
  if (!visible) throw new crm.HttpError(404, 'Not found');
  return rec;
}

// What the customer portal shows: the customer's own work, and nothing internal (no notes, no other customers).
function portalView(db, contactId) {
  const contact = db.contacts.find(c => c.id === contactId);
  if (!contact) throw new crm.HttpError(404, 'Your account is not linked to a customer');
  const day = crm.today();
  const biz = crm.branding(db);
  const mine = list => list.filter(r => r.contactId === contactId);
  return {
    contact: { name: contact.name, company: contact.company || '' },
    business: { businessName: biz.businessName, logo: biz.logo, accent: biz.accent, address: biz.address, phone: biz.phone, email: biz.email, website: biz.website },
    projects: mine(db.projects).map(x => ({ id: x.id, name: x.name, status: x.status, description: x.description, tasks: x.tasks, steps: x.steps || [] })),
    jobs: mine(db.jobs).map(x => ({ id: x.id, title: x.title, status: x.status, dueDate: x.dueDate, amountCents: x.amountCents })),
    quotes: mine(db.quotes).filter(q => q.status !== 'draft').map(q => {
      const d = crm.decorate('quotes', q, day);
      return { id: q.id, number: q.number, issueDate: q.issueDate, validUntil: q.validUntil, status: q.status,
        subtotalCents: d.subtotalCents, taxCents: d.taxCents, totalCents: d.totalCents, lines: q.lines,
        signature: q.signature || 'none', signedName: q.signedName || null, signedAt: q.signedAt || null };
    }),
    invoices: mine(db.invoices).filter(i => i.status === 'sent').map(i => {
      const d = crm.decorate('invoices', i, day);
      return { id: i.id, number: i.number, issueDate: i.issueDate, dueDate: i.dueDate, state: d.state,
        totalCents: d.totalCents, paidCents: d.paidCents, balanceCents: d.balanceCents, lines: i.lines, payments: i.payments || [] };
    }),
  };
}
const owners = db => db.users.filter(u => u.role === 'owner').length;

// ---------- files and documents ----------

function openBytes(buf) {
  const key = readKey();
  if (!key) throw new Error(`Scanned files need the key file at ${KEY_FILE}`);
  const d = crypto.createDecipheriv('aes-256-gcm', key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]);
}

function attachmentPath(meta) { return path.join(ATTACH_DIR, String(meta.id)); }

function attachmentBytes(meta) {
  const raw = fs.readFileSync(attachmentPath(meta));
  return meta.enc ? openBytes(raw) : raw;
}

function addAttachment(db, { name, mime, bytes, contactId }) {
  const key = readKey() || makeKey();
  const id = ++db.seq.attachments;
  fs.mkdirSync(ATTACH_DIR, { recursive: true });
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  // Layout: iv (12 bytes), auth tag (16 bytes), ciphertext. openBytes reads it in the same order.
  const ct = Buffer.concat([c.update(bytes), c.final()]);
  const body = Buffer.concat([iv, c.getAuthTag(), ct]);
  fs.writeFileSync(path.join(ATTACH_DIR, String(id)), body, { mode: 0o600 });
  const meta = { id, name, mime, size: bytes.length, contactId, enc: true, createdAt: new Date().toISOString() };
  db.attachments.push(meta);
  return meta;
}

// The PDF for a quote or invoice. A signed quote returns its stored signed copy.
// Narrative: paragraphs separated by blank lines. A paragraph "image: <id>" places an image from Scans.
function narrativeBlocks(db, narrative) {
  return String(narrative || '').split(/\n\s*\n/).map(x => x.trim()).filter(Boolean).map(x => {
    const m = /^image:\s*(\d+)$/.exec(x);
    if (!m) return { text: x };
    const att = db.attachments.find(a => a.id === Number(m[1]) && /^image\//.test(a.mime));
    const img = att && parseImage(attachmentBytes(att));
    return img ? { image: img } : { text: `[image ${m[1]} not found]` };
  });
}

function documentBytes(db, coll, rec, { contract = false, signature = null } = {}) {
  const meta = coll === 'quotes' && rec.signedAttachmentId && !signature && db.attachments.find(a => a.id === rec.signedAttachmentId);
  if (meta) return attachmentBytes(meta);
  const isQuote = coll === 'quotes';
  const biz = crm.branding(db);
  const contact = db.contacts.find(c => c.id === rec.contactId) || null;
  const paidCents = isQuote ? undefined : (rec.payments || []).reduce((s, x) => s + x.amountCents, 0);
  const isContract = isQuote && (contract || !!signature);
  const signable = isQuote && rec.signature === 'customer signs';
  return documentPdf({
    title: isContract ? 'CONTRACT' : (isQuote ? 'QUOTE' : 'INVOICE'), number: rec.number, issueDate: rec.issueDate || crm.today(),
    dueLabel: isQuote ? 'Valid until' : 'Due', due: isQuote ? rec.validUntil : rec.dueDate,
    biz, contact, lines: rec.lines, taxRate: rec.taxRate, totals: crm.totals(rec.lines, rec.taxRate),
    paidCents, notes: rec.notes, signature, signLine: (contract || signable) && !signature,
    narrative: isQuote ? narrativeBlocks(db, rec.narrative) : [],
    terms: isContract || signable ? (rec.terms || crm.STANDARD_TERMS) : null,
    // Your uploaded logo if it is PNG or JPEG; otherwise the Hearthside icon. SVG and WebP are not printed.
    logo: parseImage(biz.logo || fs.readFileSync(path.join(WEB_DIR, 'icon-512.png'))),
  });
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

function readRaw(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new crm.HttpError(413, 'Backup file too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

// Dates for reports and exports. Reports need both; exports may leave them open.
function dateRange(url, required) {
  const from = url.searchParams.get('from') || (required ? '' : '0000-01-01');
  const to = url.searchParams.get('to') || (required ? '' : '9999-12-31');
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (!day.test(from) || !day.test(to) || from > to) throw new crm.HttpError(400, 'Give from and to dates (YYYY-MM-DD), from on or before to');
  return { from, to };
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
  if (crm.seedDefaults(db)) save(db); // first use: default project templates

  // Public: setup state, first-user setup, sign-in.
  if (p === '/api/status' && method === 'GET') {
    const { businessName, logo, accent } = crm.branding(db);
    return send(res, 200, { configured: db.users.length > 0, businessName, logo, accent, version: APP_VERSION });
  }
  if (p === '/api/setup' && method === 'POST') {
    if (db.users.length) throw new crm.HttpError(409, 'Already set up');
    const body = await readBody(req);
    const u = { id: 1, username: cleanUsername(body.username), role: 'owner', createdAt: new Date().toISOString() };
    setPassword(u, body.password);
    db.users.push(u);
    const token = issueToken(db, 1);
    save(db);
    return send(res, 201, { token, username: u.username });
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

  // Everything below needs a signed-in user, and the user's role must allow the request.
  const user = userFromRequest(db, req);
  if (!user) throw new crm.HttpError(401, 'Sign in first');
  if (!crm.roleAllows(user.role, method, p)) throw new crm.HttpError(403, 'Your role cannot do that');
  // Recurring invoices are made the next time anyone signs in or uses the app.
  if (crm.advanceRecurring(db, crm.today(), new Date().toISOString()) > 0) save(db);

  if (p === '/api/logout' && method === 'POST') {
    const token = req.headers.authorization.slice(7);
    delete db.sessions[crm.tokenHash(token)];
    save(db);
    return send(res, 200, { ok: true });
  }
  if (p === '/api/me' && method === 'GET') return send(res, 200, { username: user.username, role: user.role });
  if (p === '/api/me/password' && method === 'POST') {
    const body = await readBody(req);
    if (!crm.checkPassword(typeof body.current === 'string' ? body.current : '', user)) throw new crm.HttpError(400, 'Your current password is wrong');
    setPassword(user, body.password);
    save(db);
    return send(res, 200, { ok: true });
  }

  // Team logins. Owners only (enforced by roleAllows).
  if (p === '/api/users' && method === 'GET') return send(res, 200, db.users.map(publicUser));
  if (p === '/api/users' && method === 'POST') {
    const body = await readBody(req);
    const username = cleanUsername(body.username);
    if (db.users.some(u => u.username === username)) throw new crm.HttpError(409, 'That username is taken');
    const role = cleanRole(body.role);
    const u = { id: Math.max(0, ...db.users.map(x => x.id)) + 1, username, role, contactId: cleanContact(db, role, body.contactId), createdAt: new Date().toISOString() };
    setPassword(u, body.password);
    db.users.push(u);
    save(db);
    return send(res, 201, publicUser(u));
  }
  if ((m = /^\/api\/users\/(\d+)$/.exec(p)) && method === 'PUT') {
    const u = db.users.find(x => x.id === Number(m[1]));
    if (!u) throw new crm.HttpError(404, 'Not found');
    const body = await readBody(req);
    const role = body.role === undefined ? u.role : cleanRole(body.role);
    if (u.role === 'owner' && role !== 'owner' && owners(db) <= 1) throw new crm.HttpError(409, 'Keep at least one owner');
    const contactId = cleanContact(db, role, body.contactId !== undefined ? body.contactId : u.contactId);
    u.role = role;
    u.contactId = contactId;
    if (body.password) setPassword(u, body.password);
    save(db);
    return send(res, 200, publicUser(u));
  }
  if ((m = /^\/api\/users\/(\d+)$/.exec(p)) && method === 'DELETE') {
    const id = Number(m[1]);
    const u = db.users.find(x => x.id === id);
    if (!u) throw new crm.HttpError(404, 'Not found');
    if (id === user.id) throw new crm.HttpError(409, 'You cannot remove your own account');
    if (u.role === 'owner' && owners(db) <= 1) throw new crm.HttpError(409, 'Keep at least one owner');
    db.users = db.users.filter(x => x.id !== id);
    for (const [k, s] of Object.entries(db.sessions)) if (s.userId === id) delete db.sessions[k];
    save(db);
    return send(res, 200, { ok: true });
  }

  // Customer portal: a customer sees and signs only its own work.
  if (p === '/api/portal' && method === 'GET') return send(res, 200, portalView(db, user.contactId));
  if ((m = /^\/api\/portal\/(quotes|invoices)\/(\d+)\/pdf$/.exec(p)) && method === 'GET') {
    const rec = ownDocument(db, user, m[1], Number(m[2]));
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${rec.number}.pdf"`, 'Cache-Control': 'no-store' });
    return res.end(documentBytes(db, m[1], rec));
  }
  if ((m = /^\/api\/portal\/quotes\/(\d+)\/sign$/.exec(p)) && method === 'POST') {
    const own = ownDocument(db, user, 'quotes', Number(m[1]));
    if (own.signature !== 'customer signs') throw new crm.HttpError(409, 'This quote does not ask for a signature');
    const q = signQuote(db, own.id, await readBody(req));
    save(db);
    return send(res, 200, crm.decorate('quotes', q, crm.today()));
  }

  // Backup: the data file as it is stored (encrypted). Restoring it needs the same key file.
  if (p === '/api/backup' && method === 'GET') {
    save(db);
    const bytes = fs.readFileSync(DATA_FILE);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="hearthside-backup-${crm.today()}.json"`, 'Cache-Control': 'no-store' });
    return res.end(bytes);
  }
  if (p === '/api/restore' && method === 'POST') {
    const bytes = await readRaw(req, MAX_RESTORE);
    let restored;
    try { restored = decodeStored(bytes, readKey()); }
    catch (err) { throw new crm.HttpError(400, `Not a valid backup: ${err.message}`); }
    if (!restored || !Array.isArray(restored.users) || !restored.users.length || crm.COLLECTION_NAMES.some(c => !Array.isArray(restored[c]))) {
      throw new crm.HttpError(400, 'Not a Hearthside backup');
    }
    if (fs.existsSync(DATA_FILE)) fs.copyFileSync(DATA_FILE, `${DATA_FILE}.before-restore`);
    save(normalise(restored));
    return send(res, 200, { ok: true });
  }

  if (p === '/api/attachments' && method === 'GET') {
    const cid = url.searchParams.get('contactId');
    const list = db.attachments.filter(a => cid === null || a.contactId === Number(cid));
    return send(res, 200, list.slice().reverse());
  }
  if (p === '/api/attachments' && method === 'POST') {
    const meta = addAttachment(db, crm.cleanAttachment(db, await readBody(req, PHOTO_BODY)));
    save(db);
    return send(res, 201, meta);
  }
  if ((m = /^\/api\/attachments\/(\d+)\/file$/.exec(p)) && method === 'GET') {
    const meta = db.attachments.find(x => x.id === Number(m[1]));
    if (!meta || !fs.existsSync(attachmentPath(meta))) throw new crm.HttpError(404, 'Not found');
    res.writeHead(200, { 'Content-Type': meta.mime, 'Cache-Control': 'private, no-store' });
    return res.end(attachmentBytes(meta));
  }
  if ((m = /^\/api\/attachments\/(\d+)$/.exec(p)) && method === 'DELETE') {
    const idx = db.attachments.findIndex(x => x.id === Number(m[1]));
    if (idx < 0) throw new crm.HttpError(404, 'Not found');
    fs.rmSync(attachmentPath(db.attachments[idx]), { force: true });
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
    const pdf = documentBytes(db, m[1], rec);
    try {
      const transport = nodemailer.createTransport({ host: smtp.host, port: smtp.port, secure: smtp.secure, auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined });
      await transport.sendMail({
        from: smtp.from, to, subject: msg.subject, html: msg.html, text: msg.text,
        attachments: [{ filename: `${rec.number}.pdf`, content: pdf, contentType: 'application/pdf' }],
      });
    } catch (err) {
      throw new crm.HttpError(502, `Email could not be sent: ${err.message}`);
    }
    // A draft that has gone out becomes "sent", so it can take payments.
    if (rec.status === 'draft') rec.status = 'sent';
    rec.updatedAt = new Date().toISOString();
    save(db);
    return send(res, 200, { ok: true, to });
  }
  if ((m = /^\/api\/quotes\/(\d+)\/sign$/.exec(p)) && method === 'POST') {
    const q = signQuote(db, Number(m[1]), await readBody(req));
    save(db);
    return send(res, 200, crm.decorate('quotes', q, crm.today()));
  }
  if (p === '/api/schema' && method === 'GET') return send(res, 200, { collections: crm.COLLECTIONS });
  if (p === '/api/dashboard' && method === 'GET') return send(res, 200, crm.dashboard(db));
  if ((m = /^\/api\/export\/([a-z]+)$/.exec(p)) && method === 'GET') {
    const { from, to } = dateRange(url, false);
    const csv = crm.exportCsv(db, m[1], from, to);
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${m[1]}-${from}-to-${to}.csv"`, 'Cache-Control': 'no-store' });
    return res.end(csv);
  }
  if ((m = /^\/api\/(quotes|invoices)\/(\d+)\/pdf$/.exec(p)) && method === 'GET') {
    const rec = db[m[1]].find(r => r.id === Number(m[2]));
    if (!rec) throw new crm.HttpError(404, 'Not found');
    const bytes = documentBytes(db, m[1], rec, { contract: url.searchParams.get('contract') === '1' });
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${rec.number}.pdf"`, 'Cache-Control': 'no-store' });
    return res.end(bytes);
  }
  if ((m = /^\/api\/(quotes|invoices)\/(\d+)\/link$/.exec(p)) && method === 'POST') {
    const rec = db[m[1]].find(r => r.id === Number(m[2]));
    if (!rec) throw new crm.HttpError(404, 'Not found');
    if (!VIEWABLE[m[1]](rec)) throw new crm.HttpError(409, 'Send it first, then make a view link');
    if (!rec.viewToken) { rec.viewToken = crypto.randomBytes(24).toString('base64url'); save(db); }
    return send(res, 200, { url: `/view/${rec.viewToken}` });
  }
  if (p === '/api/pipeline' && method === 'GET') return send(res, 200, crm.pipeline(db, crm.today()));
  if (p === '/api/reports/pl' && method === 'GET') {
    const { from, to } = dateRange(url, true);
    return send(res, 200, crm.plStatement(db, from, to));
  }
  if (p === '/api/reports/tax' && method === 'GET') {
    const { from, to } = dateRange(url, true);
    return send(res, 200, crm.taxSummary(db, from, to));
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
    if (url.pathname.startsWith('/view/') && req.method === 'GET') return viewDocument(res, url.pathname.slice(6));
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
