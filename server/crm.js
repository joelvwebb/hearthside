'use strict';
// Business logic: schema, validation, totals, reports. No I/O here, so it is easy to test.
const crypto = require('node:crypto');

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

// Money is always integer cents. Rates are percentages (8.25 = 8.25%).
// Standard contract sections for a quote's terms page. Each section: a title line, a blank line, then the body.
const STANDARD_TERMS = [
  'Scope of work', 'The work is the one described in the lines of this quote. Anything not listed is extra and is quoted separately before it starts.', '',
  'Price and payment', 'The price is the total shown on this quote. Invoices are due within 30 days unless we agree otherwise in writing.', '',
  'Changes', 'Changes to the scope are agreed in writing before the work starts. A change may alter the price and the timing.', '',
  'Timing', 'Dates depend on timely replies and on materials arriving. We will tell you promptly if a delay changes the agreed dates.', '',
  'Cancellation', 'Either party may end this agreement by written notice. Work done and materials ordered up to that point are payable.', '',
  'Ownership', 'Files, materials and finished work pass to the customer when the balance is paid in full.', '',
  'Liability', 'Our liability under this agreement is limited to the amount paid under it.', '',
  'Acceptance', 'Signing this page accepts this quote and these terms.',
].join('\n');

const COLLECTIONS = {
  contacts: { label: 'Contacts', fields: [
    { name: 'kind', type: 'select', options: ['customer', 'lead', 'vendor'], def: 'customer' },
    { name: 'name', type: 'text', required: true },
    { name: 'company', type: 'text' },
    { name: 'email', type: 'text' },
    { name: 'phone', type: 'text' },
    { name: 'address', type: 'textarea' },
    { name: 'notes', type: 'textarea' },
  ] },
  projects: { label: 'Projects', fields: [
    { name: 'name', type: 'text', required: true },
    { name: 'contactId', type: 'ref', ref: 'contacts' },
    { name: 'templateId', type: 'ref', ref: 'templates' },
    { name: 'status', type: 'select', options: ['planning', 'active', 'on_hold', 'complete'], def: 'planning' },
    { name: 'description', type: 'textarea' },
    { name: 'steps', type: 'steps' },
    { name: 'tasks', type: 'tasks' },
  ] },
  templates: { label: 'Project templates', fields: [
    { name: 'name', type: 'text', required: true },
    { name: 'description', type: 'textarea' },
    { name: 'steps', type: 'steps' },
  ] },
  jobs: { label: 'Jobs', fields: [
    { name: 'title', type: 'text', required: true },
    { name: 'contactId', type: 'ref', ref: 'contacts' },
    { name: 'projectId', type: 'ref', ref: 'projects' },
    { name: 'status', type: 'select', options: ['open', 'in_progress', 'done', 'cancelled'], def: 'open' },
    { name: 'dueDate', type: 'date' },
    { name: 'amountCents', type: 'money' },
    { name: 'notes', type: 'textarea' },
  ] },
  quotes: { label: 'Quotes', fields: [
    { name: 'number', type: 'auto', prefix: 'Q-' },
    { name: 'contactId', type: 'ref', ref: 'contacts', required: true },
    { name: 'jobId', type: 'ref', ref: 'jobs' },
    { name: 'issueDate', type: 'date' },
    { name: 'validUntil', type: 'date' },
    { name: 'status', type: 'select', options: ['draft', 'sent', 'accepted', 'declined'], def: 'draft' },
    { name: 'signature', type: 'select', options: ['none', 'customer signs'], def: 'none' },
    { name: 'narrative', type: 'textarea' },
    { name: 'terms', type: 'textarea', def: STANDARD_TERMS },
    { name: 'taxRate', type: 'rate' },
    { name: 'lines', type: 'lines' },
    { name: 'notes', type: 'textarea' },
  ] },
  invoices: { label: 'Invoices', fields: [
    { name: 'number', type: 'auto', prefix: 'INV-' },
    { name: 'contactId', type: 'ref', ref: 'contacts', required: true },
    { name: 'jobId', type: 'ref', ref: 'jobs' },
    { name: 'quoteId', type: 'ref', ref: 'quotes' },
    { name: 'issueDate', type: 'date' },
    { name: 'dueDate', type: 'date' },
    { name: 'status', type: 'select', options: ['draft', 'sent', 'void'], def: 'draft' },
    { name: 'taxRate', type: 'rate' },
    { name: 'lines', type: 'lines' },
    { name: 'notes', type: 'textarea' },
  ] },
  services: { label: 'Services', fields: [
    { name: 'name', type: 'text', required: true },
    { name: 'unit', type: 'text' },
    { name: 'unitCents', type: 'money' },
    { name: 'description', type: 'textarea' },
  ] },
  expenses: { label: 'Expenses', fields: [
    { name: 'date', type: 'date', required: true },
    { name: 'amountCents', type: 'money', required: true },
    { name: 'category', type: 'select', options: ['supplies', 'travel', 'software', 'rent', 'utilities', 'wages', 'other'], def: 'other' },
    { name: 'vendor', type: 'text' },
    { name: 'description', type: 'textarea' },
  ] },
  recurring: { label: 'Recurring invoices', fields: [
    { name: 'name', type: 'text', required: true },
    { name: 'contactId', type: 'ref', ref: 'contacts', required: true },
    { name: 'frequency', type: 'select', options: ['monthly', 'quarterly', 'yearly'], def: 'monthly' },
    { name: 'nextDate', type: 'date', required: true },
    { name: 'status', type: 'select', options: ['active', 'paused'], def: 'active' },
    { name: 'taxRate', type: 'rate' },
    { name: 'lines', type: 'lines' },
    { name: 'notes', type: 'textarea' },
  ] },
};
const COLLECTION_NAMES = Object.keys(COLLECTIONS);

// Templates for the usual multi-step jobs. Added once, on first use; edit or delete them freely.
const DEFAULT_TEMPLATES = [
  { name: 'Website build', description: 'A new website from scratch.', steps: [
    'Discovery call and brief', 'Sitemap and content plan', 'Design concepts', 'Design approved', 'Site build',
    'Content and images added', 'Testing on phones and desktops', 'Launch', 'Handover and training'] },
  { name: 'Website rebuild', description: 'Replacing an existing website.', steps: [
    'Audit the current site', 'Goals and what to keep or change', 'Sitemap and content plan', 'Design concepts',
    'Design approved', 'Rebuild pages', 'Move content and set up redirects', 'Testing on phones and desktops',
    'Launch and monitoring', 'Handover'] },
];

function seedDefaults(db, now = new Date().toISOString()) {
  if (db.seeded) return false;
  for (const t of DEFAULT_TEMPLATES) {
    createRecord(db, 'templates', { name: t.name, description: t.description, steps: t.steps.map(title => ({ title, status: 'pending' })) }, now);
  }
  db.seeded = true;
  return true;
}

// Who may do what. Owner does everything; office runs the business; field works jobs, contacts and scans.
const ROLES = ['owner', 'office', 'field', 'customer'];
const FIELD_READ = /^\/api\/(me|schema|dashboard|pipeline|settings|services|contacts|jobs|projects|templates|expenses|attachments)(\/\d+(\/file)?)?$/;
const FIELD_WRITE = /^\/api\/(contacts|jobs|projects|expenses|attachments)(\/\d+)?$/;
function roleAllows(role, method, p) {
  if (role === 'owner') return true;
  // Customer portal: its own projects, quotes and invoices (read), signing its own quote, and its own account.
  if (role === 'customer') {
    if (p === '/api/logout' || p === '/api/me' || p === '/api/me/password') return true;
    if (method === 'GET') return /^\/api\/portal(\/(quotes|invoices)\/\d+\/pdf)?$/.test(p);
    if (method === 'POST') return /^\/api\/portal\/quotes\/\d+\/sign$/.test(p);
    return false;
  }
  if (/^\/api\/(users|backup|restore)(\/|$)/.test(p)) return false;
  if (p === '/api/settings' && method !== 'GET') return false;
  if (role === 'office') return true;
  if (p === '/api/logout' || p === '/api/me/password') return true;
  if (method === 'GET') return FIELD_READ.test(p);
  if (method === 'DELETE') return /^\/api\/attachments\/\d+$/.test(p);
  return (method === 'POST' || method === 'PUT') && FIELD_WRITE.test(p);
}

function newDb() {
  const db = { seq: {}, users: [], sessions: {}, attachments: [] };
  for (const c of COLLECTION_NAMES) { db[c] = []; db.seq[c] = 0; }
  db.seq.attachments = 0;
  return db;
}

// ---------- validation ----------

function text(v, label, max) {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new HttpError(400, `${label} must be text`);
  const s = v.trim();
  if (s.length > max) throw new HttpError(400, `${label} is too long`);
  return s;
}

function isoDate(v, label) {
  const s = text(v, label, 64);
  if (s === '') return '';
  // Round-trip so impossible dates such as 2026-02-30 are refused.
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
  if (!ok) throw new HttpError(400, `${label} must be a date (YYYY-MM-DD)`);
  return s;
}

function int(v, label, min, max) {
  if (v === undefined || v === null || v === '') return 0;
  if (!Number.isSafeInteger(v) || v < min || v > max) throw new HttpError(400, `${label} must be a whole number in range`);
  return v;
}

function num(v, label, min, max) {
  if (v === undefined || v === null || v === '') return 0;
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new HttpError(400, `${label} must be a number in range`);
  return v;
}

function cleanLines(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 200) throw new HttpError(400, 'Lines must be a list of up to 200 items');
  return v
    .map(l => ({
      description: text(l && l.description, 'Line description', 300),
      qty: num(l && l.qty !== undefined ? l.qty : 1, 'Quantity', 0, 1e6),
      unitCents: int(l && l.unitCents, 'Unit price', 0, 1e12),
    }))
    .filter(l => l.description || l.unitCents);
}

function cleanTasks(v, existing) {
  if (!Array.isArray(v)) return [];
  const done = new Map((existing || []).map(t => [t.title, t.done === true]));
  return v
    .map(x => text(typeof x === 'string' ? x : x && x.title, 'Task', 200))
    .filter(Boolean)
    .map(title => ({ title, done: done.get(title) === true }));
}

// Project steps: a title and where it stands. Exactly one step is normally 'current'.
const STEP_STATUSES = ['pending', 'current', 'done'];
function cleanSteps(v) {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 50) throw new HttpError(400, 'Steps must be a list of up to 50 items');
  return v
    .map(s => ({ title: text(s && s.title, 'Step', 200), status: STEP_STATUSES.includes(s && s.status) ? s.status : 'pending' }))
    .filter(s => s.title);
}

function cleanField(db, f, v, existing) {
  switch (f.type) {
    case 'text': return text(v, f.name, 300);
    case 'textarea': return text(v, f.name, 5000);
    case 'date': return isoDate(v, f.name);
    case 'select': {
      if (v === undefined || v === null || v === '') return f.def === undefined ? null : f.def;
      if (!f.options.includes(v)) throw new HttpError(400, `${f.name} must be one of: ${f.options.join(', ')}`);
      return v;
    }
    case 'ref': {
      if (v === undefined || v === null || v === '') return null;
      if (!Number.isSafeInteger(v) || !db[f.ref].some(r => r.id === v)) throw new HttpError(400, `${f.name} refers to a record that does not exist`);
      return v;
    }
    case 'money': return int(v, f.name, 0, 1e12);
    case 'rate': return num(v, 'Tax rate', 0, 100);
    case 'lines': return cleanLines(v);
    case 'tasks': return cleanTasks(v, existing && existing.tasks);
    case 'steps': return cleanSteps(v);
    default: throw new Error(`unknown field type ${f.type}`);
  }
}

// Turns client input into a stored record. Unknown keys are dropped; 'auto' fields come from existing.
function cleanRecord(db, coll, input, existing) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Expected a JSON object');
  const out = {};
  for (const f of COLLECTIONS[coll].fields) {
    if (f.type === 'auto') { out[f.name] = existing ? existing[f.name] : null; continue; }
    const v = cleanField(db, f, input[f.name], existing);
    if (f.required && (v === '' || v === null || v === 0)) throw new HttpError(400, `${f.name} is required`);
    out[f.name] = v;
  }
  return out;
}

// ---------- totals and derived state ----------

function totals(lines, taxRate) {
  const subtotalCents = lines.reduce((s, l) => s + Math.round(l.qty * l.unitCents), 0);
  const taxCents = Math.round(subtotalCents * (taxRate || 0) / 100);
  return { subtotalCents, taxCents, totalCents: subtotalCents + taxCents };
}

function today() { return new Date().toISOString().slice(0, 10); }

function decorate(coll, rec, day) {
  if (coll === 'quotes') return { ...rec, ...totals(rec.lines, rec.taxRate) };
  if (coll !== 'invoices') return rec;
  const t = totals(rec.lines, rec.taxRate);
  const paidCents = (rec.payments || []).reduce((s, p) => s + p.amountCents, 0);
  const balanceCents = rec.status === 'void' ? 0 : t.totalCents - paidCents;
  let state = rec.status;
  if (rec.status === 'sent' && t.totalCents > 0 && balanceCents <= 0) state = 'paid';
  else if (rec.status === 'sent' && rec.dueDate && rec.dueDate < day && balanceCents > 0) state = 'overdue';
  return { ...rec, ...t, paidCents, balanceCents, state };
}

// Refuse to delete a contact, job or quote that something else still points at.
function assertNotReferenced(db, coll, id) {
  for (const c of COLLECTION_NAMES) {
    for (const f of COLLECTIONS[c].fields) {
      if (f.type === 'ref' && f.ref === coll && db[c].some(r => r[f.name] === id)) {
        throw new HttpError(409, `This is used by ${COLLECTIONS[c].label.toLowerCase()}; remove or change those first`);
      }
    }
  }
}

// ---------- record operations (mutate db in place; caller saves) ----------

function listRecords(db, coll, q, day = today()) {
  const needle = (q || '').trim().toLowerCase();
  return db[coll]
    .filter(r => !needle || Object.values(r).some(v => typeof v === 'string' && v.toLowerCase().includes(needle)))
    .slice().sort((a, b) => b.id - a.id)
    .map(r => decorate(coll, r, day));
}

function createRecord(db, coll, input, now = new Date().toISOString()) {
  const data = cleanRecord(db, coll, input, null);
  const id = ++db.seq[coll];
  const f = COLLECTIONS[coll].fields.find(x => x.type === 'auto');
  if (f) data[f.name] = f.prefix + String(id).padStart(4, '0');
  // A project made from a template starts with the template's steps; the first one is current.
  if (coll === 'projects' && data.templateId && !data.steps.length) {
    data.steps = db.templates.find(t => t.id === data.templateId).steps.map(s => ({ title: s.title, status: 'pending' }));
  }
  // Whatever the steps came from, a new project starts on its first step.
  if (coll === 'projects' && data.steps.length && data.steps.every(s => s.status === 'pending')) data.steps[0].status = 'current';
  const rec = { id, ...data, createdAt: now, updatedAt: now };
  if (coll === 'invoices') rec.payments = [];
  db[coll].push(rec);
  return rec;
}

function updateRecord(db, coll, id, input, now = new Date().toISOString()) {
  const idx = db[coll].findIndex(r => r.id === id);
  if (idx < 0) throw new HttpError(404, 'Not found');
  const old = db[coll][idx];
  if (coll === 'quotes' && old.signedAt) throw new HttpError(409, 'Signed contracts cannot be changed');
  const rec = { ...old, ...cleanRecord(db, coll, input, old), updatedAt: now };
  db[coll][idx] = rec;
  return rec;
}

function deleteRecord(db, coll, id) {
  const idx = db[coll].findIndex(r => r.id === id);
  if (idx < 0) throw new HttpError(404, 'Not found');
  if (coll === 'quotes' && db[coll][idx].signedAt) throw new HttpError(409, 'Signed contracts cannot be deleted');
  assertNotReferenced(db, coll, id);
  // Issued invoices are kept for the books; void them instead.
  if (coll === 'invoices' && db[coll][idx].status !== 'draft') throw new HttpError(409, 'Void an invoice instead of deleting it');
  db[coll].splice(idx, 1);
}

// Turns a quote into a draft invoice, keeping the lines and the link back to the quote.
function quoteToInvoice(db, quoteId, now = new Date().toISOString()) {
  const q = db.quotes.find(r => r.id === quoteId);
  if (!q) throw new HttpError(404, 'Quote not found');
  const issue = now.slice(0, 10);
  const due = new Date(Date.parse(issue) + 30 * 86400000).toISOString().slice(0, 10);
  return createRecord(db, 'invoices', {
    contactId: q.contactId, jobId: q.jobId, quoteId: q.id, issueDate: issue, dueDate: due,
    status: 'draft', taxRate: q.taxRate, lines: q.lines, notes: q.notes,
  }, now);
}

function recordPayment(db, invoiceId, input, now = new Date().toISOString()) {
  const inv = db.invoices.find(r => r.id === invoiceId);
  if (!inv) throw new HttpError(404, 'Invoice not found');
  if (inv.status !== 'sent') throw new HttpError(409, 'Only sent invoices can take payments');
  const amountCents = int(input && input.amountCents, 'Payment amount', 1, 1e12);
  const date = isoDate(input && input.date, 'Payment date') || now.slice(0, 10);
  const method = text(input && input.method, 'Method', 50);
  const d = decorate('invoices', inv, today());
  if (amountCents > d.balanceCents) throw new HttpError(400, 'Payment is more than the balance due');
  inv.payments.push({ id: inv.payments.length + 1, date, amountCents, method });
  inv.updatedAt = now;
  return decorate('invoices', inv, today());
}

// ---------- recurring invoices, contracts, roles, tax ----------

const FREQ_MONTHS = { monthly: 1, quarterly: 3, yearly: 12 };
const plusDays = (day, n) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);

// Adds months to a YYYY-MM-DD date, keeping the day or the last day of a shorter month.
function addMonths(day, n) {
  const [y, m, d] = day.split('-').map(Number);
  const t = m - 1 + n;
  const ny = y + Math.floor(t / 12), nm = t % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ny, nm, Math.min(d, last))).toISOString().slice(0, 10);
}

// Creates a draft invoice for each active schedule that is due, then moves it on. Drafts, so you review before sending.
function advanceRecurring(db, day, now = new Date().toISOString()) {
  let created = 0;
  for (const r of db.recurring) {
    if (r.status !== 'active' || !r.nextDate) continue;
    for (let guard = 0; r.nextDate <= day && guard < 60; guard++) {
      createRecord(db, 'invoices', {
        contactId: r.contactId, issueDate: r.nextDate, dueDate: plusDays(r.nextDate, 30),
        status: 'draft', taxRate: r.taxRate, lines: r.lines, notes: r.notes,
      }, now);
      r.nextDate = addMonths(r.nextDate, FREQ_MONTHS[r.frequency] || 1);
      r.updatedAt = now;
      created++;
    }
  }
  return created;
}

// Sales tax on invoices issued in the period, by month (issue date basis, not drafts or void invoices).
function taxSummary(db, from, to) {
  const months = new Map();
  for (const inv of db.invoices) {
    if (inv.status !== 'sent' || !inv.issueDate || inv.issueDate < from || inv.issueDate > to) continue;
    const t = totals(inv.lines, inv.taxRate);
    const key = inv.issueDate.slice(0, 7);
    const m = months.get(key) || { period: key, salesCents: 0, taxCents: 0 };
    m.salesCents += t.subtotalCents;
    m.taxCents += t.taxCents;
    months.set(key, m);
  }
  const periods = [...months.values()].sort((a, b) => a.period.localeCompare(b.period));
  const sum = k => periods.reduce((s, p) => s + p[k], 0);
  return { from, to, periods, salesCents: sum('salesCents'), taxCents: sum('taxCents') };
}

// Marks a quote accepted and signed. The caller attaches the signed PDF and saves.
function markSigned(db, quoteId, name, now = new Date().toISOString()) {
  const q = db.quotes.find(r => r.id === quoteId);
  if (!q) throw new HttpError(404, 'Quote not found');
  if (q.status === 'declined') throw new HttpError(409, 'A declined quote cannot be signed');
  if (q.signedAt) throw new HttpError(409, 'This contract is already signed');
  Object.assign(q, { status: 'accepted', signedName: name, signedAt: now, updatedAt: now });
  return q;
}

// A drawn signature arrives as a PNG data URL. Anything else is refused before it reaches the PDF writer.
function cleanSignature(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Expected a JSON object');
  const name = text(input.name, 'Name', 120);
  if (!name) throw new HttpError(400, 'Type the name of the person signing');
  const png = typeof input.signature === 'string' ? input.signature : '';
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(png) || png.length > 300000) throw new HttpError(400, 'Draw the signature first');
  return { name, png };
}

// ---------- reports ----------

function dashboard(db, day = today()) {
  const invoices = db.invoices.map(i => decorate('invoices', i, day));
  const month = day.slice(0, 7);
  const monthIncome = db.invoices.reduce((s, i) => s + (i.payments || [])
    .filter(p => p.date.startsWith(month)).reduce((a, p) => a + p.amountCents, 0), 0);
  const monthExpenses = db.expenses.filter(e => e.date.startsWith(month)).reduce((s, e) => s + e.amountCents, 0);
  const overdue = invoices.filter(i => i.state === 'overdue');
  return {
    openJobs: db.jobs.filter(j => j.status === 'open' || j.status === 'in_progress').length,
    openQuotes: db.quotes.filter(q => q.status === 'sent').length,
    receivableCents: invoices.filter(i => i.status === 'sent').reduce((s, i) => s + i.balanceCents, 0),
    overdueCount: overdue.length,
    overdueCents: overdue.reduce((s, i) => s + i.balanceCents, 0),
    monthIncomeCents: monthIncome,
    monthExpenseCents: monthExpenses,
    monthProfitCents: monthIncome - monthExpenses,
  };
}

function profitReport(db, year) {
  const y = String(year);
  const months = Array.from({ length: 12 }, (_, i) => ({
    month: `${y}-${String(i + 1).padStart(2, '0')}`, incomeCents: 0, expenseCents: 0, profitCents: 0,
  }));
  for (const inv of db.invoices) {
    for (const p of inv.payments || []) {
      const m = months.find(x => x.month === p.date.slice(0, 7));
      if (m && p.date.startsWith(y)) m.incomeCents += p.amountCents;
    }
  }
  const byCategory = {};
  for (const e of db.expenses) {
    if (!e.date.startsWith(y)) continue;
    const m = months.find(x => x.month === e.date.slice(0, 7));
    if (m) m.expenseCents += e.amountCents;
    byCategory[e.category] = (byCategory[e.category] || 0) + e.amountCents;
  }
  for (const m of months) m.profitCents = m.incomeCents - m.expenseCents;
  const sum = k => months.reduce((s, m) => s + m[k], 0);
  return {
    year: Number(y), months, byCategory,
    totalIncomeCents: sum('incomeCents'), totalExpenseCents: sum('expenseCents'), totalProfitCents: sum('profitCents'),
  };
}

// Standard profit and loss for any date range (inclusive). Income is cash received; costs are expenses.
function plStatement(db, from, to) {
  const inRange = d => d >= from && d <= to;
  const incomeCents = db.invoices.reduce((s, inv) => s + (inv.payments || [])
    .filter(p => inRange(p.date)).reduce((a, p) => a + p.amountCents, 0), 0);
  const byCategory = {};
  for (const e of db.expenses) if (inRange(e.date)) byCategory[e.category] = (byCategory[e.category] || 0) + e.amountCents;
  const expenseLines = Object.entries(byCategory).sort((a, b) => b[1] - a[1]).map(([category, cents]) => ({ category, cents }));
  const expenseCents = expenseLines.reduce((s, l) => s + l.cents, 0);
  return { from, to, incomeCents, expenseLines, expenseCents, netProfitCents: incomeCents - expenseCents };
}

// ---------- pipeline: contact to contract to paid ----------

// Each customer sits at the furthest stage its quotes, jobs and invoices reach.
const PIPELINE_STAGES = [
  { id: 'lead', label: 'Contact' },
  { id: 'quoted', label: 'Quote sent' },
  { id: 'contract', label: 'Contract' },
  { id: 'working', label: 'In progress' },
  { id: 'invoiced', label: 'Invoiced' },
  { id: 'paid', label: 'Paid' },
];

function pipeline(db, day) {
  const rank = id => PIPELINE_STAGES.findIndex(st => st.id === id);
  const at = new Map(db.contacts.filter(c => c.kind !== 'vendor').map(c => [c.id, 'lead']));
  const reach = (contactId, stage) => {
    if (at.has(contactId) && rank(stage) > rank(at.get(contactId))) at.set(contactId, stage);
  };
  for (const q of db.quotes) {
    if (q.status === 'accepted') reach(q.contactId, 'contract');
    else if (q.status === 'sent') reach(q.contactId, 'quoted');
  }
  for (const j of db.jobs) if (j.status === 'open' || j.status === 'in_progress' || j.status === 'done') reach(j.contactId, 'working');
  for (const inv of db.invoices) {
    if (inv.status === 'draft' || inv.status === 'void') continue;
    reach(inv.contactId, 'invoiced');
    if (decorate('invoices', inv, day).state === 'paid') reach(inv.contactId, 'paid');
  }
  const byName = (a, b) => a.name.localeCompare(b.name);
  return PIPELINE_STAGES.map(st => ({
    ...st,
    contacts: db.contacts.filter(c => at.get(c.id) === st.id)
      .map(c => ({ id: c.id, name: c.name, company: c.company || '' })).sort(byName),
  }));
}

// ---------- CSV exports ----------

// Cells a spreadsheet would read as formulas get a leading apostrophe.
function csvCell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function toCsv(header, rows) {
  return [header, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

const money2 = c => (c / 100).toFixed(2);

// dateOf picks the field a date range applies to; contacts have no date, so they are always included.
const EXPORTS = {
  invoices: { dateOf: r => r.issueDate, header: ['Number', 'Issue date', 'Due date', 'Client', 'Status', 'Total', 'Paid', 'Balance'],
    row: (r, c) => [r.number, r.issueDate, r.dueDate, c(r.contactId), r.state, money2(r.totalCents), money2(r.paidCents), money2(r.balanceCents)],
    records: db => db.invoices.map(r => decorate('invoices', r, today())) },
  quotes: { dateOf: r => r.issueDate, header: ['Number', 'Issue date', 'Valid until', 'Client', 'Status', 'Total'],
    row: (r, c) => [r.number, r.issueDate, r.validUntil, c(r.contactId), r.status, money2(r.totalCents)],
    records: db => db.quotes.map(r => decorate('quotes', r, today())) },
  payments: { dateOf: r => r.date, header: ['Date', 'Invoice', 'Client', 'Method', 'Amount'],
    row: (r, c) => [r.date, r.invoice, c(r.contactId), r.method, money2(r.amountCents)],
    records: db => db.invoices.flatMap(inv => (inv.payments || []).map(p => ({ ...p, invoice: inv.number, contactId: inv.contactId }))) },
  expenses: { dateOf: r => r.date, header: ['Date', 'Category', 'Vendor', 'Description', 'Amount'],
    row: r => [r.date, r.category, r.vendor, r.description, money2(r.amountCents)],
    records: db => db.expenses },
  jobs: { dateOf: r => r.dueDate, header: ['Title', 'Client', 'Status', 'Due date', 'Amount'],
    row: (r, c) => [r.title, c(r.contactId), r.status, r.dueDate, money2(r.amountCents || 0)],
    records: db => db.jobs },
  tax: { dateOf: r => r.issueDate, header: ['Number', 'Issue date', 'Client', 'Sales', 'Tax rate %', 'Tax collected'],
    row: (r, c) => [r.number, r.issueDate, c(r.contactId), money2(r.subtotalCents), r.taxRate, money2(r.taxCents)],
    records: db => db.invoices.filter(i => i.status === 'sent').map(r => decorate('invoices', r, today())) },
  contacts: { dateOf: null, header: ['Name', 'Company', 'Type', 'Email', 'Phone', 'Address'],
    row: r => [r.name, r.company, r.kind, r.email, r.phone, r.address],
    records: db => db.contacts },
};

function exportCsv(db, kind, from, to) {
  const def = EXPORTS[kind];
  if (!def) throw new HttpError(404, 'Unknown export');
  const names = new Map(db.contacts.map(c => [c.id, c.name]));
  const clientName = id => names.get(id) || '';
  const recs = def.records(db).filter(r => !def.dateOf || (def.dateOf(r) >= from && def.dateOf(r) <= to));
  return toCsv(def.header, recs.map(r => def.row(r, clientName)));
}

// ---------- passwords and tokens ----------

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}

function checkPassword(password, user) {
  const { hash } = hashPassword(password, user.salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(user.hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function tokenHash(token) { return crypto.createHash('sha256').update(token).digest('hex'); }

// ---------- branding (business name, logo, accent colour) ----------

const BRAND_DEFAULTS = { businessName: 'Hearthside', logo: '', accent: '#5B5BD6', address: '', phone: '', email: '', website: '', taxId: '', footer: '' };

function branding(db) {
  const { smtp, ...saved } = db.settings || {};
  return { ...BRAND_DEFAULTS, ...saved };
}

// SMTP settings. The password is never returned to the browser; an empty password keeps the saved one.
function smtpPublic(db) {
  const x = (db.settings && db.settings.smtp) || null;
  return x ? { host: x.host, port: x.port, secure: x.secure, user: x.user, from: x.from, hasPassword: !!x.pass } : null;
}

function cleanSmtp(input, existing) {
  if (!input || !input.host) return null;
  const host = text(input.host, 'SMTP server', 200);
  const port = int(input.port, 'SMTP port', 1, 65535) || 587;
  const user = text(input.user, 'SMTP user', 200);
  const from = text(input.from, 'From address', 200);
  if (!/^[^\s@]+@[^\s@]+$/.test(from)) throw new HttpError(400, 'From address must be an email address');
  const pass = typeof input.pass === 'string' && input.pass !== '' ? input.pass.slice(0, 500) : (existing && existing.pass) || '';
  return { host, port, secure: input.secure === true, user, pass, from };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const escapeHtml = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Builds the email for a quote or invoice. Every value is escaped before it goes into HTML.
function documentEmail(kind, rec, contact, biz) {
  const business = biz.businessName;
  const contactLines = [biz.address, biz.phone, biz.email, biz.website, biz.taxId ? 'Tax no. ' + biz.taxId : '']
    .filter(Boolean).map(escapeHtml).join('<br>');
  const t = totals(rec.lines, rec.taxRate);
  const money = c => `$${(c / 100).toFixed(2)}`;
  const isQuote = kind === 'quote';
  const title = isQuote ? `Quote ${rec.number}` : `Invoice ${rec.number}`;
  const rows = rec.lines.map(l => `<tr><td>${escapeHtml(l.description)}</td><td style="text-align:right">${l.qty}</td>` +
    `<td style="text-align:right">${money(l.unitCents)}</td><td style="text-align:right">${money(Math.round(l.qty * l.unitCents))}</td></tr>`).join('');
  const due = isQuote ? (rec.validUntil ? `Valid until ${rec.validUntil}` : '') : (rec.dueDate ? `Due ${rec.dueDate}` : '');
  const balance = isQuote ? '' : `<p><strong>Balance due: ${money(Math.max(0, t.totalCents - (rec.payments || []).reduce((s, p) => s + p.amountCents, 0)))}</strong></p>`;
  const html = `<div style="font-family:Arial,sans-serif;color:#1B1D2A">` +
    `<h2 style="margin:0 0 4px">${escapeHtml(business)}</h2><p style="margin:0 0 16px;color:#666">${escapeHtml(title)}${due ? ' · ' + escapeHtml(due) : ''}</p>` +
    `<p>Dear ${escapeHtml(contact ? contact.name : 'customer')},</p>` +
    `<p>${isQuote ? 'Please find our quote below.' : 'Please find your invoice below.'}</p>` +
    `<table style="border-collapse:collapse;width:100%" cellpadding="6"><thead><tr style="border-bottom:1px solid #ccc">` +
    `<th style="text-align:left">Item</th><th style="text-align:right">Qty</th><th style="text-align:right">Price</th><th style="text-align:right">Amount</th></tr></thead>` +
    `<tbody>${rows}</tbody></table>` +
    `<p style="text-align:right">Subtotal ${money(t.subtotalCents)}<br>Tax ${money(t.taxCents)}<br><strong>Total ${money(t.totalCents)}</strong></p>` +
    balance + (rec.notes ? `<p>${escapeHtml(rec.notes)}</p>` : '') +
    `<p style="color:#666">${escapeHtml(business)}<br>${contactLines}</p>${biz.footer ? `<p style="color:#666">${escapeHtml(biz.footer)}</p>` : ''}</div>`;
  const textLines = [title, due, '', ...rec.lines.map(l => `${l.description}: ${l.qty} x ${money(l.unitCents)}`),
    '', `Total ${money(t.totalCents)}`, rec.notes || '', ...[biz.businessName, biz.address, biz.phone, biz.email, biz.footer].filter(Boolean)];
  return { subject: `${title} from ${business}`, html, text: textLines.filter(x => x !== undefined).join('\n') };
}



function cleanBranding(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Expected a JSON object');
  const businessName = text(input.businessName, 'Business name', 60);
  if (!businessName) throw new HttpError(400, 'Business name is required');
  const logo = text(input.logo, 'Logo', 300000);
  if (logo && !/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/.test(logo)) {
    throw new HttpError(400, 'Logo must be a PNG, JPEG, WebP or SVG image under 200 KB');
  }
  const accent = text(input.accent, 'Accent colour', 7) || BRAND_DEFAULTS.accent;
  if (!/^#[0-9a-fA-F]{6}$/.test(accent)) throw new HttpError(400, 'Accent colour must look like #5B5BD6');
  const email = text(input.email, 'Business email', 200);
  if (email && !EMAIL_RE.test(email)) throw new HttpError(400, 'Business email must be an email address');
  const extra = {};
  for (const k of ['address', 'phone', 'website', 'taxId', 'footer']) {
    extra[k] = text(input[k], k, k === 'address' || k === 'footer' ? 500 : 120);
  }
  return { businessName, logo, accent, email, ...extra };
}

// ---------- scanned documents (photos stored as files; metadata here) ----------

const ATTACHMENT_MIME = ['image/jpeg', 'image/png', 'image/webp'];
const ATTACHMENT_MAX_BYTES = 6 * 1024 * 1024;

// Checks the first bytes so a renamed file cannot pass as an image.
function looksLikeImage(bytes, mime) {
  if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === 'image/png') return bytes.subarray(0, 4).toString('hex') === '89504e47';
  return bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP';
}

function cleanAttachment(db, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'Expected a JSON object');
  if (!ATTACHMENT_MIME.includes(input.mime)) throw new HttpError(400, 'Only JPEG, PNG or WebP images can be stored');
  if (typeof input.data !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(input.data)) throw new HttpError(400, 'Image data must be base64');
  const bytes = Buffer.from(input.data, 'base64');
  if (!bytes.length || bytes.length > ATTACHMENT_MAX_BYTES) throw new HttpError(400, 'Image must be under 6 MB');
  if (!looksLikeImage(bytes, input.mime)) throw new HttpError(400, 'File contents do not match its type');
  const contactId = input.contactId == null ? null : input.contactId;
  if (contactId !== null && !(Number.isSafeInteger(contactId) && db.contacts.some(c => c.id === contactId))) {
    throw new HttpError(400, 'contactId refers to a contact that does not exist');
  }
  return { name: text(input.name, 'File name', 120) || 'scan', mime: input.mime, bytes, contactId };
}

module.exports = {
  STANDARD_TERMS,
  HttpError, COLLECTIONS, COLLECTION_NAMES, newDb, cleanRecord, totals, decorate, today,
  listRecords, createRecord, updateRecord, deleteRecord, quoteToInvoice, recordPayment,
  dashboard, profitReport, plStatement, pipeline, exportCsv, toCsv, hashPassword, checkPassword, tokenHash, branding, cleanBranding, smtpPublic, cleanSmtp, documentEmail, EMAIL_RE,
  cleanAttachment, ATTACHMENT_MAX_BYTES,
  ROLES, roleAllows, advanceRecurring, taxSummary, markSigned, cleanSignature, seedDefaults, cleanSteps,
};
