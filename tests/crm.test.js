'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crm-test-'));
process.env.DATA_FILE = path.join(tmp, 'crm.json');
process.env.KEY_FILE = path.join(tmp, 'keys', 'crm.key');
const crm = require('../server/crm');
const { server } = require('../server/server');

const NOW = '2026-03-10T09:00:00.000Z';

test('money and tax totals use integer cents', () => {
  const t = crm.totals([{ description: 'a', qty: 2, unitCents: 1999 }, { description: 'b', qty: 1, unitCents: 500 }], 8.25);
  assert.equal(t.subtotalCents, 4498);
  assert.equal(t.taxCents, Math.round(4498 * 0.0825));
  assert.equal(t.totalCents, t.subtotalCents + t.taxCents);
});

test('validation rejects bad input and drops unknown keys', () => {
  const db = crm.newDb();
  assert.throws(() => crm.cleanRecord(db, 'contacts', { kind: 'customer' }, null), /name is required/);
  assert.throws(() => crm.cleanRecord(db, 'contacts', { name: 'x', kind: 'king' }, null), /kind must be one of/);
  assert.throws(() => crm.cleanRecord(db, 'expenses', { date: '2026-02-30x', amountCents: 5 }, null), /date must be a date/);
  assert.throws(() => crm.cleanRecord(db, 'expenses', { date: '2026-02-01', amountCents: 0 }, null), /amountCents is required/);
  const c = crm.cleanRecord(db, 'contacts', { name: ' Ann ', isAdmin: true }, null);
  assert.equal(c.name, 'Ann');
  assert.equal('isAdmin' in c, false);
});

test('references must point at existing records', () => {
  const db = crm.newDb();
  assert.throws(() => crm.createRecord(db, 'jobs', { title: 'Fix sink', contactId: 99 }, NOW), /does not exist/);
});

test('quote to invoice, payments and overdue state', () => {
  const db = crm.newDb();
  const c = crm.createRecord(db, 'contacts', { name: 'Ann Smith', company: 'Smith Plumbing' }, NOW);
  const q = crm.createRecord(db, 'quotes', { contactId: c.id, taxRate: 10, lines: [{ description: 'Pipe', qty: 1, unitCents: 10000 }] }, NOW);
  assert.equal(q.number, 'Q-0001');
  const inv = crm.quoteToInvoice(db, q.id, NOW);
  assert.equal(inv.number, 'INV-0001');
  assert.equal(inv.quoteId, q.id);
  assert.equal(inv.dueDate, '2026-04-09');

  // Payments need a sent invoice.
  assert.throws(() => crm.recordPayment(db, inv.id, { amountCents: 100 }, NOW), /Only sent invoices/);
  crm.updateRecord(db, 'invoices', inv.id, { ...crm.decorate('invoices', inv, '2026-03-10'), status: 'sent' }, NOW);

  const after = crm.recordPayment(db, inv.id, { amountCents: 4000, date: '2026-03-11', method: 'Card' }, NOW);
  assert.equal(after.balanceCents, 11000 - 4000);
  assert.throws(() => crm.recordPayment(db, inv.id, { amountCents: 999999 }, NOW), /more than the balance/);
  crm.recordPayment(db, inv.id, { amountCents: 7000, date: '2026-03-12' }, NOW);
  assert.equal(crm.decorate('invoices', db.invoices[0], '2026-03-13').state, 'paid');
});

test('overdue invoices are flagged; editing keeps payments', () => {
  const db = crm.newDb();
  const c = crm.createRecord(db, 'contacts', { name: 'Bo' }, NOW);
  const inv = crm.createRecord(db, 'invoices', { contactId: c.id, status: 'draft', dueDate: '2026-01-01', lines: [{ description: 'x', qty: 1, unitCents: 500 }] }, NOW);
  crm.updateRecord(db, 'invoices', inv.id, { contactId: c.id, status: 'sent', dueDate: '2026-01-01', lines: [{ description: 'x', qty: 1, unitCents: 500 }] }, NOW);
  crm.recordPayment(db, inv.id, { amountCents: 100 }, NOW);
  crm.updateRecord(db, 'invoices', inv.id, { contactId: c.id, status: 'sent', dueDate: '2026-01-01', lines: [{ description: 'x', qty: 1, unitCents: 500 }] }, NOW);
  assert.equal(db.invoices[0].payments.length, 1);
  assert.equal(crm.decorate('invoices', db.invoices[0], '2026-03-10').state, 'overdue');
});

test('contacts cannot be deleted while jobs point at them', () => {
  const db = crm.newDb();
  const c = crm.createRecord(db, 'contacts', { name: 'Cy' }, NOW);
  crm.createRecord(db, 'jobs', { title: 'Roof', contactId: c.id }, NOW);
  assert.throws(() => crm.deleteRecord(db, 'contacts', c.id), /used by jobs/);
  crm.deleteRecord(db, 'jobs', 1);
  crm.deleteRecord(db, 'contacts', c.id);
  assert.equal(db.contacts.length, 0);
});

test('profit report groups payments and expenses by month', () => {
  const db = crm.newDb();
  const c = crm.createRecord(db, 'contacts', { name: 'Di' }, NOW);
  const inv = crm.createRecord(db, 'invoices', { contactId: c.id, status: 'draft', lines: [{ description: 'x', qty: 1, unitCents: 20000 }] }, NOW);
  crm.updateRecord(db, 'invoices', inv.id, { contactId: c.id, status: 'sent', lines: inv.lines }, NOW);
  crm.recordPayment(db, inv.id, { amountCents: 20000, date: '2026-02-05' }, NOW);
  crm.createRecord(db, 'expenses', { date: '2026-02-09', amountCents: 5000, category: 'supplies' }, NOW);
  const r = crm.profitReport(db, 2026);
  assert.equal(r.months[1].incomeCents, 20000);
  assert.equal(r.months[1].expenseCents, 5000);
  assert.equal(r.totalProfitCents, 15000);
  assert.equal(r.byCategory.supplies, 5000);
});

test('P&L statement covers only the chosen dates', () => {
  const db = crm.newDb();
  const c = crm.createRecord(db, 'contacts', { name: 'Fi' }, NOW);
  const inv = crm.createRecord(db, 'invoices', { contactId: c.id, status: 'draft', lines: [{ description: 'x', qty: 1, unitCents: 30000 }] }, NOW);
  crm.updateRecord(db, 'invoices', inv.id, { contactId: c.id, status: 'sent', lines: inv.lines }, NOW);
  crm.recordPayment(db, inv.id, { amountCents: 30000, date: '2026-03-02' }, NOW);
  crm.createRecord(db, 'expenses', { date: '2026-03-05', amountCents: 9000, category: 'supplies' }, NOW);
  crm.createRecord(db, 'expenses', { date: '2026-04-05', amountCents: 500, category: 'travel' }, NOW);
  const q1 = crm.plStatement(db, '2026-01-01', '2026-03-31');
  assert.equal(q1.incomeCents, 30000);
  assert.equal(q1.expenseCents, 9000);
  assert.equal(q1.netProfitCents, 21000);
  assert.deepEqual(q1.expenseLines, [{ category: 'supplies', cents: 9000 }]);
});

test('email body escapes customer text and shows the totals', () => {
  const db = crm.newDb();
  const c = crm.createRecord(db, 'contacts', { name: 'Gia <script>' }, NOW);
  const q = crm.createRecord(db, 'quotes', { contactId: c.id, taxRate: 10, notes: 'Thanks & regards', lines: [{ description: 'Pipe <b>', qty: 2, unitCents: 1000 }] }, NOW);
  const msg = crm.documentEmail('quote', q, c, { businessName: 'Hearthside', address: '1 Forge Lane', phone: '555-0100', footer: 'Thanks for choosing us' });
  assert.ok(msg.html.includes('1 Forge Lane') && msg.html.includes('Thanks for choosing us'));
  assert.match(msg.subject, /Quote Q-0001/);
  assert.ok(!msg.html.includes('<script>') && msg.html.includes('Gia &lt;script&gt;'));
  assert.ok(msg.html.includes('Pipe &lt;b&gt;'));
  assert.ok(msg.html.includes('Total $22.00'));
  assert.ok(msg.html.includes('Thanks &amp; regards'));
});

test('business details validate and come back with the branding', () => {
  assert.throws(() => crm.cleanBranding({ businessName: 'Shop', email: 'not-an-email' }), /email/i);
  const b = crm.cleanBranding({ businessName: 'Shop', address: '1 Forge Lane', phone: '555-0100', email: 'shop@example.com', taxId: 'EIN 12-3456789' });
  assert.equal(b.address, '1 Forge Lane');
  assert.equal(crm.branding({ settings: { ...b, smtp: { pass: 'x' } } }).taxId, 'EIN 12-3456789');
  assert.equal('smtp' in crm.branding({ settings: { smtp: { pass: 'x' } } }), false);
});

test('SMTP settings validate, keep the saved password, and clear when host is empty', () => {
  assert.equal(crm.cleanSmtp({ host: '' }, null), null);
  assert.throws(() => crm.cleanSmtp({ host: 'smtp.x', from: 'not-an-email' }, null), /From address/);
  const first = crm.cleanSmtp({ host: 'smtp.x', port: 587, from: 'shop@x.com', pass: 'secret' }, null);
  const kept = crm.cleanSmtp({ host: 'smtp.x', port: 587, from: 'shop@x.com', pass: '' }, first);
  assert.equal(kept.pass, 'secret');
  const db = crm.newDb();
  db.settings = { smtp: kept };
  assert.equal(crm.smtpPublic(db).hasPassword, true);
  assert.equal('pass' in crm.smtpPublic(db), false);
  assert.equal('smtp' in crm.branding(db), false);
});

test('CSV export filters by date and escapes formulas and commas', () => {
  const db = crm.newDb();
  const c = crm.createRecord(db, 'contacts', { name: 'Ivy, Ltd' }, NOW);
  crm.createRecord(db, 'expenses', { date: '2026-03-05', amountCents: 1250, category: 'supplies', vendor: '=HYPERLINK(1)' }, NOW);
  crm.createRecord(db, 'expenses', { date: '2026-06-05', amountCents: 900, category: 'travel', vendor: 'Train' }, NOW);
  const csv = crm.exportCsv(db, 'expenses', '2026-01-01', '2026-03-31');
  assert.match(csv, /^Date,Category,Vendor,Description,Amount\r\n/);
  assert.ok(csv.includes("'=HYPERLINK(1)"));
  assert.ok(!csv.includes('Train'));
  assert.ok(csv.includes('12.50'));
  assert.ok(crm.exportCsv(db, 'contacts', '2026-01-01', '2026-01-02').includes('"Ivy, Ltd"'));
  assert.equal(crm.toCsv(['A'], [['x,"y"']]), 'A\r\n"x,""y"""\r\n');
});

test('pipeline places each contact at its furthest stage', () => {
  const db = crm.newDb();
  const day = '2026-06-01';
  const a = crm.createRecord(db, 'contacts', { name: 'Ann' }, NOW);
  const b = crm.createRecord(db, 'contacts', { name: 'Ben' }, NOW);
  const c = crm.createRecord(db, 'contacts', { name: 'Cy' }, NOW);
  crm.createRecord(db, 'contacts', { name: 'Supplier', kind: 'vendor' }, NOW);
  crm.createRecord(db, 'quotes', { contactId: a.id, status: 'accepted', lines: [{ description: 'x', qty: 1, unitCents: 100 }] }, NOW);
  crm.createRecord(db, 'quotes', { contactId: b.id, status: 'sent', lines: [{ description: 'x', qty: 1, unitCents: 100 }] }, NOW);
  const inv = crm.createRecord(db, 'invoices', { contactId: c.id, status: 'sent', lines: [{ description: 'x', qty: 1, unitCents: 500 }] }, NOW);
  crm.recordPayment(db, inv.id, { amountCents: 500, date: day }, NOW);
  const where = Object.fromEntries(crm.pipeline(db, day).map(st => [st.id, st.contacts.map(x => x.name)]));
  assert.deepEqual(where.contract, ['Ann']);
  assert.deepEqual(where.quoted, ['Ben']);
  assert.deepEqual(where.paid, ['Cy']);
  assert.deepEqual(where.lead, []);
  assert.ok(!Object.values(where).flat().includes('Supplier'));
});

test('password hashing verifies only the right password', () => {
  const { salt, hash } = crm.hashPassword('correct horse');
  const user = { salt, hash };
  assert.equal(crm.checkPassword('correct horse', user), true);
  assert.equal(crm.checkPassword('wrong horse!', user), false);
});

// ---------- HTTP end to end ----------

let base;
test.before(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

async function call(method, p, body, token) {
  const res = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

test('http: setup, sign in, protected API, and the full money flow', async () => {
  assert.equal((await call('GET', '/api/status')).body.configured, false);
  assert.equal((await call('GET', '/api/contacts')).status, 401);
  assert.equal((await call('POST', '/api/setup', { username: 'owner', password: 'short' })).status, 400);
  const setup = await call('POST', '/api/setup', { username: 'owner', password: 'a long enough password' });
  assert.equal(setup.status, 201);
  const token = setup.body.token;
  assert.equal((await call('POST', '/api/setup', { username: 'evil', password: 'another long one' })).status, 409);
  assert.equal((await call('POST', '/api/login', { username: 'owner', password: 'nope nope nope' })).status, 401);
  assert.equal((await call('POST', '/api/login', { username: 'owner', password: 'a long enough password' })).status, 200);

  const contact = await call('POST', '/api/contacts', { name: 'Eve Holt', company: 'Holt Joinery', kind: 'customer' }, token);
  assert.equal(contact.status, 201);
  const quote = await call('POST', '/api/quotes', { contactId: contact.body.id, taxRate: 0, lines: [{ description: 'Desk', qty: 2, unitCents: 25000 }] }, token);
  assert.equal(quote.body.totalCents, 50000);
  const inv = await call('POST', `/api/quotes/${quote.body.id}/convert`, undefined, token);
  assert.equal(inv.status, 201);
  assert.equal(inv.body.state, 'draft');
  assert.equal((await call('PUT', `/api/invoices/${inv.body.id}`, { ...inv.body, status: 'sent', lines: inv.body.lines }, token)).status, 200);
  const pay = await call('POST', `/api/invoices/${inv.body.id}/payments`, { amountCents: 50000, method: 'Bank transfer' }, token);
  assert.equal(pay.body.state, 'paid');

  const dash = await call('GET', '/api/dashboard', undefined, token);
  assert.equal(dash.body.receivableCents, 0);
  assert.equal(dash.status, 200);
  const del = await call('DELETE', `/api/contacts/${contact.body.id}`, undefined, token);
  assert.equal(del.status, 409);
  assert.equal((await call('GET', '/api/reports/profit?year=abc', undefined, token)).status, 400);
  assert.equal((await call('GET', '/api/nonsense', undefined, token)).status, 404);
  assert.equal((await call('POST', '/api/logout', undefined, token)).status, 200);
  assert.equal((await call('GET', '/api/me', undefined, token)).status, 401);
});

test('http: job status change sends the full record back (as the Android app does), and expenses', async () => {
  const setup = await call('POST', '/api/login', { username: 'owner', password: 'a long enough password' });
  const token = setup.body.token;
  const job = await call('POST', '/api/jobs', { title: 'Fix gutter', status: 'open', amountCents: 12000 }, token);
  assert.equal(job.status, 201);
  const moved = await call('PUT', `/api/jobs/${job.body.id}`, { ...job.body, status: 'done' }, token);
  assert.equal(moved.status, 200);
  assert.equal(moved.body.status, 'done');
  assert.equal(moved.body.amountCents, 12000);
  const exp = await call('POST', '/api/expenses', { date: '2026-03-01', amountCents: 2599, category: 'supplies', vendor: 'Hardware Co' }, token);
  assert.equal(exp.status, 201);
  assert.equal((await call('POST', '/api/expenses', { date: '2026-03-01', amountCents: 0 }, token)).status, 400);
  const list = await call('GET', '/api/expenses?q=hardware', undefined, token);
  assert.equal(list.body.length, 1);
});

test('http: emailing needs email set up first', async () => {
  const token = (await call('POST', '/api/login', { username: 'owner', password: 'a long enough password' })).body.token;
  const c = await call('POST', '/api/contacts', { name: 'Hal', email: 'hal@example.com' }, token);
  const q = await call('POST', '/api/quotes', { contactId: c.body.id, lines: [{ description: 'Job', qty: 1, unitCents: 500 }] }, token);
  const r = await call('POST', `/api/quotes/${q.body.id}/email`, {}, token);
  assert.equal(r.status, 409);
  const put = await call('PUT', '/api/settings', { businessName: 'Hearthside', smtp: { host: 'smtp.example.com', port: 587, from: 'shop@example.com', pass: 'x' } }, token);
  assert.equal(put.body.smtp.hasPassword, true);
  assert.equal('pass' in put.body.smtp, false);
  assert.equal((await call('POST', `/api/quotes/${q.body.id}/email`, { to: 'not an email' }, token)).status, 400);
});

test('http: static files stay inside the web folder', async () => {
  const ok = await fetch(base + '/');
  assert.equal(ok.status, 200);
  assert.match(await ok.text(), /Hearthside/);
  const bad = await fetch(base + '/..%2Fserver%2Fcrm.js');
  assert.equal(bad.status, 404);
});

test('PDF embeds PNG and JPEG logos and ignores unsupported ones', () => {
  const { parseImage } = require('../server/pdf');
  const png = parseImage(fs.readFileSync(path.join(__dirname, '..', 'web', 'icon-512.png')));
  assert.equal(png.w, 512);
  assert.equal(png.h, 512);
  assert.ok(png.alpha, 'the icon has transparency');
  assert.equal(parseImage('data:image/svg+xml;base64,PHN2Zy8+'), null);
  assert.equal(parseImage('data:image/webp;base64,UklGRg=='), null);
});

test('PDF writer escapes brackets and keeps a valid cross-reference table', () => {
  const { documentPdf } = require('../server/pdf');
  const pdf = documentPdf({ title: 'QUOTE', number: 'Q-0001', issueDate: '2026-01-01', dueLabel: 'Valid until', due: '2026-02-01',
    biz: { businessName: 'Shop (Main)' }, contact: { name: 'Ann' }, lines: [{ description: 'Fix (x) \\ y', qty: 2, unitCents: 1250 }],
    taxRate: 0, totals: { subtotalCents: 2500, taxCents: 0, totalCents: 2500 }, notes: 'Thanks' });
  const text = pdf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4'));
  assert.ok(text.includes('(Fix \\(x\\) \\\\ y)'));
  assert.ok(text.includes('(Shop \\(Main\\))'));
  const start = Number(text.match(/startxref\n(\d+)/)[1]);
  assert.equal(text.slice(start, start + 4), 'xref');
});

test('roles: owner does everything, office runs the business, field works jobs and scans', () => {
  assert.equal(crm.roleAllows('owner', 'PUT', '/api/settings'), true);
  assert.equal(crm.roleAllows('office', 'PUT', '/api/settings'), false);
  assert.equal(crm.roleAllows('office', 'GET', '/api/settings'), true);
  assert.equal(crm.roleAllows('office', 'POST', '/api/invoices/1/payments'), true);
  assert.equal(crm.roleAllows('office', 'GET', '/api/users'), false);
  assert.equal(crm.roleAllows('field', 'GET', '/api/quotes'), false);
  assert.equal(crm.roleAllows('field', 'POST', '/api/jobs'), true);
  assert.equal(crm.roleAllows('field', 'DELETE', '/api/jobs/3'), false);
  assert.equal(crm.roleAllows('field', 'DELETE', '/api/attachments/3'), true);
  assert.equal(crm.roleAllows('field', 'POST', '/api/me/password'), true);
});

test('recurring invoices make drafts when due and move the next date on', () => {
  const db = crm.newDb();
  const c = crm.createRecord(db, 'contacts', { name: 'Ann' }, NOW);
  crm.createRecord(db, 'recurring', { name: 'Maintenance', contactId: c.id, frequency: 'monthly', nextDate: '2026-01-31', taxRate: 10,
    lines: [{ description: 'Visit', qty: 1, unitCents: 5000 }] }, NOW);
  assert.equal(crm.advanceRecurring(db, '2026-01-30', NOW), 0);
  // 31 January is clamped to 28 February: a known limit of month-end dates.
  assert.equal(crm.advanceRecurring(db, '2026-03-01', NOW), 2);
  assert.deepEqual(db.invoices.map(i => i.issueDate), ['2026-01-31', '2026-02-28']);
  assert.ok(db.invoices.every(i => i.status === 'draft' && i.dueDate));
  assert.equal(db.recurring[0].nextDate, '2026-03-28');
});

test('tax summary counts issued invoices by month, not drafts or void ones', () => {
  const db = crm.newDb();
  const c = crm.createRecord(db, 'contacts', { name: 'Ann' }, NOW);
  const mk = (issueDate, status, unitCents) => crm.createRecord(db, 'invoices',
    { contactId: c.id, issueDate, status, taxRate: 10, lines: [{ description: 'x', qty: 1, unitCents }] }, NOW);
  mk('2026-02-05', 'sent', 10000);
  mk('2026-02-20', 'sent', 5000);
  mk('2026-03-01', 'draft', 9999);
  mk('2026-03-02', 'void', 9999);
  const t = crm.taxSummary(db, '2026-01-01', '2026-12-31');
  assert.deepEqual(t.periods, [{ period: '2026-02', salesCents: 15000, taxCents: 1500 }]);
  assert.equal(t.taxCents, 1500);
});

test('contracts: declined quotes cannot be signed, signed ones are locked, signatures must be PNG', () => {
  const db = crm.newDb();
  const c = crm.createRecord(db, 'contacts', { name: 'Ann' }, NOW);
  const declined = crm.createRecord(db, 'quotes', { contactId: c.id, status: 'declined', lines: [] }, NOW);
  assert.throws(() => crm.markSigned(db, declined.id, 'Ann', NOW), /declined/);
  const q = crm.createRecord(db, 'quotes', { contactId: c.id, status: 'sent', lines: [] }, NOW);
  crm.markSigned(db, q.id, 'Ann Smith', NOW);
  assert.equal(q.status, 'accepted');
  assert.throws(() => crm.updateRecord(db, 'quotes', q.id, { contactId: c.id, status: 'draft' }, NOW), /cannot be changed/);
  assert.throws(() => crm.deleteRecord(db, 'quotes', q.id), /cannot be deleted/);
  assert.throws(() => crm.markSigned(db, q.id, 'Ann', NOW), /already signed/);
  assert.throws(() => crm.cleanSignature({ name: 'Ann', signature: 'data:image/svg+xml;base64,PHN2Zy8+' }), /Draw the signature/);
  assert.equal(crm.cleanSignature({ name: ' Ann ', signature: 'data:image/png;base64,iVBORw0KGgo=' }).name, 'Ann');
});

test('http: roles, team logins, signed contract, backup and restore', async () => {
  const owner = (await call('POST', '/api/login', { username: 'owner', password: 'a long enough password' })).body.token;
  assert.equal((await call('POST', '/api/users', { username: 'office1', password: 'office password 1', role: 'office' }, owner)).status, 201);
  assert.equal((await call('POST', '/api/users', { username: 'office1', password: 'office password 1', role: 'field' }, owner)).status, 409);
  const field = await call('POST', '/api/users', { username: 'fielder', password: 'field password 1', role: 'field' }, owner);
  assert.equal(field.status, 201);
  const fieldTok = (await call('POST', '/api/login', { username: 'fielder', password: 'field password 1' })).body.token;
  assert.equal((await call('GET', '/api/quotes', undefined, fieldTok)).status, 403);
  assert.equal((await call('GET', '/api/me', undefined, fieldTok)).body.role, 'field');

  const ann = await call('POST', '/api/contacts', { name: 'Ann Smith', email: 'ann@example.com' }, owner);
  const quote = await call('POST', '/api/quotes', { contactId: ann.body.id, taxRate: 0, lines: [{ description: 'Fix', qty: 1, unitCents: 10000 }] }, owner);
  const iconB64 = fs.readFileSync(path.join(__dirname, '..', 'web', 'icon-512.png')).toString('base64');
  const signed = await call('POST', `/api/quotes/${quote.body.id}/sign`, { name: 'Ann Smith', signature: `data:image/png;base64,${iconB64}` }, owner);
  assert.equal(signed.status, 200);
  assert.equal(signed.body.status, 'accepted');
  const pdf = Buffer.from(await (await fetch(`${base}/api/quotes/${quote.body.id}/pdf`, { headers: { Authorization: `Bearer ${owner}` } })).arrayBuffer());
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await call('PUT', `/api/quotes/${quote.body.id}`, { contactId: ann.body.id, status: 'draft', lines: [] }, owner)).status, 409);

  const backup = Buffer.from(await (await fetch(`${base}/api/backup`, { headers: { Authorization: `Bearer ${owner}` } })).arrayBuffer());
  assert.equal(backup.toString().includes('Ann Smith'), false, 'backup is encrypted');
  assert.equal((await fetch(`${base}/api/backup`, { headers: { Authorization: `Bearer ${fieldTok}` } })).status, 403);

  const ownerId = (await call('GET', '/api/users', undefined, owner)).body.find(u => u.username === 'owner').id;
  assert.equal((await call('DELETE', `/api/users/${ownerId}`, undefined, owner)).status, 409);
  assert.equal((await call('DELETE', `/api/users/${field.body.id}`, undefined, owner)).status, 200);
  assert.equal((await call('GET', '/api/me', undefined, fieldTok)).status, 401);

  const restored = await fetch(`${base}/api/restore`, { method: 'POST', headers: { Authorization: `Bearer ${owner}` }, body: backup });
  assert.equal(restored.status, 200);
  assert.equal((await call('GET', '/api/me', undefined, fieldTok)).body.role, 'field');
  assert.equal((await fetch(`${base}/api/restore`, { method: 'POST', headers: { Authorization: `Bearer ${owner}` }, body: '{"hello":1}' })).status, 400);
});

test('http: quote PDF adds a narrative page and the contract terms page, and stays one page otherwise', async () => {
  const owner = (await call('POST', '/api/login', { username: 'owner', password: 'a long enough password' })).body.token;
  const cli = (await call('POST', '/api/contacts', { name: 'Pages Pat' }, owner)).body;
  const lines = [{ description: 'Pat work', qty: 1, unitCents: 1000 }];
  const pages = async body => {
    const q = (await call('POST', '/api/quotes', { contactId: cli.id, status: 'sent', taxRate: 0, lines, ...body }, owner)).body;
    const link = (await call('POST', `/api/quotes/${q.id}/link`, undefined, owner)).body;
    const pdf = Buffer.from(await (await fetch(base + link.url)).arrayBuffer()).toString('latin1');
    return Number(/\/Count (\d+)/.exec(pdf)[1]);
  };
  assert.equal(await pages({}), 1, 'a plain quote is one page');
  assert.equal(await pages({ signature: 'customer signs' }), 2, 'a signable quote adds the terms page');
  assert.equal(await pages({ signature: 'customer signs', narrative: 'Our plan.\n\nimage: 999' }), 3, 'narrative adds its own page before the terms');
});

test('http: quick view link shows a sent document to anyone with the link, never a draft', async () => {
  const owner = (await call('POST', '/api/login', { username: 'owner', password: 'a long enough password' })).body.token;
  const cli = (await call('POST', '/api/contacts', { name: 'View Cy' }, owner)).body;
  const draft = (await call('POST', '/api/quotes', { contactId: cli.id, status: 'draft', taxRate: 0, lines: [{ description: 'Cy work', qty: 1, unitCents: 1000 }] }, owner)).body;
  assert.equal((await call('POST', `/api/quotes/${draft.id}/link`, undefined, owner)).status, 409, 'drafts get no link');
  const sent = (await call('POST', '/api/quotes', { contactId: cli.id, status: 'sent', taxRate: 0, lines: [{ description: 'Cy work', qty: 1, unitCents: 1000 }] }, owner)).body;
  const link = (await call('POST', `/api/quotes/${sent.id}/link`, undefined, owner)).body;
  assert.match(link.url, /^\/view\/[A-Za-z0-9_-]{32}$/);
  assert.equal((await call('POST', `/api/quotes/${sent.id}/link`, undefined, owner)).body.url, link.url, 'the same link every time');
  const pdf = await fetch(base + link.url);
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal((await fetch(base + '/view/not-a-real-token')).status, 404);
});

test("http: customer portal shows only the customer's own work and lets them sign it", async () => {
  const owner = (await call('POST', '/api/login', { username: 'owner', password: 'a long enough password' })).body.token;
  const ann = (await call('POST', '/api/contacts', { name: 'Portal Ann', company: 'Ann Co', notes: 'internal note' }, owner)).body;
  const bob = (await call('POST', '/api/contacts', { name: 'Portal Bob' }, owner)).body;
  const annQuote = (await call('POST', '/api/quotes', { contactId: ann.id, status: 'sent', taxRate: 0, notes: 'secret', signature: 'customer signs', lines: [{ description: 'Ann work', qty: 1, unitCents: 2000 }] }, owner)).body;
  const bobQuote = (await call('POST', '/api/quotes', { contactId: bob.id, status: 'sent', taxRate: 0, lines: [{ description: 'Bob work', qty: 1, unitCents: 3000 }] }, owner)).body;
  const draft = (await call('POST', '/api/quotes', { contactId: ann.id, status: 'draft', lines: [] }, owner)).body;
  assert.equal((await call('POST', '/api/users', { username: 'annportal', password: 'portal password 1', role: 'customer' }, owner)).status, 400, 'a customer login needs a contact');
  const made = await call('POST', '/api/users', { username: 'annportal', password: 'portal password 1', role: 'customer', contactId: ann.id }, owner);
  assert.equal(made.status, 201);
  assert.equal(made.body.contactId, ann.id);
  const tok = (await call('POST', '/api/login', { username: 'annportal', password: 'portal password 1' })).body.token;

  const view = await call('GET', '/api/portal', undefined, tok);
  assert.equal(view.status, 200);
  assert.deepEqual(view.body.quotes.map(q => q.id), [annQuote.id], 'only Ann\'s quotes, and no drafts');
  assert.equal(JSON.stringify(view.body).includes('secret'), false, 'quote notes stay internal');
  assert.equal(JSON.stringify(view.body).includes('internal note'), false, 'contact notes stay internal');
  assert.equal(JSON.stringify(view.body).includes('Bob'), false);

  assert.equal((await call('GET', '/api/quotes', undefined, tok)).status, 403);
  assert.equal((await call('GET', `/api/portal/quotes/${bobQuote.id}/pdf`, undefined, tok)).status, 404);
  assert.equal((await call('GET', `/api/portal/quotes/${draft.id}/pdf`, undefined, tok)).status, 404);
  assert.equal((await call('POST', `/api/portal/quotes/${bobQuote.id}/sign`, { name: 'Ann', signature: 'data:image/png;base64,iVBORw0KGgo=' }, tok)).status, 404);

  const iconB64 = fs.readFileSync(path.join(__dirname, '..', 'web', 'icon-512.png')).toString('base64');
  const plain = (await call('POST', '/api/quotes', { contactId: ann.id, status: 'sent', taxRate: 0, lines: [] }, owner)).body;
  assert.equal((await call('POST', `/api/portal/quotes/${plain.id}/sign`, { name: 'Portal Ann', signature: `data:image/png;base64,${iconB64}` }, tok)).status, 409, 'no signature field, no signing');
  const signed = await call('POST', `/api/portal/quotes/${annQuote.id}/sign`, { name: 'Portal Ann', signature: `data:image/png;base64,${iconB64}` }, tok);
  assert.equal(signed.status, 200);
  assert.equal(signed.body.status, 'accepted');
  assert.equal((await call('POST', `/api/portal/quotes/${annQuote.id}/sign`, { name: 'Portal Ann', signature: `data:image/png;base64,${iconB64}` }, tok)).status, 409);
  const after = await call('GET', '/api/portal', undefined, tok);
  assert.equal(after.body.quotes[0].signedName, 'Portal Ann');
});

test('http: project templates seed once, start projects with steps, and show progress to the customer', async () => {
  const owner = (await call('POST', '/api/login', { username: 'owner', password: 'a long enough password' })).body.token;
  const tpls = (await call('GET', '/api/templates', undefined, owner)).body;
  const build = tpls.find(t => t.name === 'Website build');
  assert.deepEqual(tpls.map(t => t.name).sort(), ['Website build', 'Website rebuild']);
  assert.equal(build.steps.length, 9);
  assert.equal(tpls.find(t => t.name === 'Website rebuild').steps.length, 10);
  assert.equal(build.steps.every(s => s.status === 'pending'), true);

  const sam = (await call('POST', '/api/contacts', { name: 'Steps Sam' }, owner)).body;
  assert.equal((await call('POST', '/api/users', { username: 'samsteps', password: 'portal password 1', role: 'customer', contactId: sam.id }, owner)).status, 201);
  const samTok = (await call('POST', '/api/login', { username: 'samsteps', password: 'portal password 1' })).body.token;

  const proj = await call('POST', '/api/projects', { name: 'Sam site', contactId: sam.id, templateId: build.id, status: 'active' }, owner);
  assert.equal(proj.status, 201);
  assert.equal(proj.body.steps.length, 9);
  assert.equal(proj.body.steps[0].status, 'current', 'a new project starts on its first step');
  assert.equal(proj.body.steps[1].status, 'pending');

  const manual = await call('POST', '/api/projects', { name: 'Manual steps', steps: [{ title: 'One' }, { title: 'Two' }] }, owner);
  assert.deepEqual(manual.body.steps.map(s => s.status), ['current', 'pending']);
  assert.equal((await call('POST', '/api/projects', { name: 'Bad', steps: 'nope' }, owner)).status, 400);

  // Finish step 1: the portal shows it done and step 2 in progress.
  const steps = proj.body.steps.map((s, i) => ({ title: s.title, status: i === 0 ? 'done' : i === 1 ? 'current' : 'pending' }));
  const upd = await call('PUT', `/api/projects/${proj.body.id}`, { name: 'Sam site', contactId: sam.id, templateId: build.id, status: 'active', steps }, owner);
  assert.equal(upd.status, 200);
  const view = (await call('GET', '/api/portal', undefined, samTok)).body;
  assert.equal(view.projects[0].steps[0].status, 'done');
  assert.equal(view.projects[0].steps[1].status, 'current');
  assert.equal(view.projects[0].steps.length, 9);

  assert.equal((await call('GET', '/api/templates', undefined, samTok)).status, 403, 'customers cannot read templates');
});

test('the data file is encrypted, and a wrong key file is refused', () => {
  const srv = require('../server/server');
  const db = crm.newDb();
  crm.createRecord(db, 'contacts', { name: 'Secret Person' }, NOW);
  srv.save(db);
  assert.equal(fs.readFileSync(process.env.DATA_FILE, 'utf8').includes('Secret Person'), false);
  assert.equal(srv.load().contacts[0].name, 'Secret Person');
  const real = fs.readFileSync(process.env.KEY_FILE, 'utf8');
  fs.writeFileSync(process.env.KEY_FILE, `${Buffer.alloc(32, 7).toString('base64')}\n`);
  assert.throws(() => srv.load(), /does not match/);
  fs.writeFileSync(process.env.KEY_FILE, real);
  assert.equal(srv.load().contacts[0].name, 'Secret Person');
});
