'use strict';
// Single-page UI. Forms are generated from the server's schema, so the rules live in one place.
const CURRENCY = 'USD';
const NS = 'http://www.w3.org/2000/svg';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ICONS = {
  pipeline: 'M3 5h4v14H3zM10 5h4v9h-4zM17 5h4v5h-4z',
  dashboard: 'M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z',
  contacts: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-4 4-6 8-6s8 2 8 6',
  jobs: 'M4 7h16v13H4zM9 7V4h6v3',
  projects: 'M3 6h6l2 2h10v11H3z',
  templates: 'M5 4h14v4H5zM5 10h14v4H5zM5 16h9v4H5z',
  quotes: 'M6 3h9l4 4v14H6zM14 3v5h5M9 13h7M9 17h7',
  invoices: 'M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2zM9 8h6M9 12h6',
  expenses: 'M3 7h18v12H3zM3 11h18M7 15h3',
  services: 'M3 12l9-9h8v8l-9 9zM16 7h.01',
  recurring: 'M4 12a8 8 0 0 1 14-5M20 12a8 8 0 0 1-14 5M18 3v4h-4M6 21v-4h4',
  portal: 'M4 4h16v16H4zM8 9h8M8 13h8M8 17h5',
  scans: 'M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3',
  reports: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  settings: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM4 12h2M18 12h2M12 4v2M12 18v2',
};
const SECTIONS = [
  ['dashboard', 'Dashboard'], ['contacts', 'Contacts'], ['pipeline', 'Pipeline'], ['jobs', 'Jobs'], ['projects', 'Projects'],
  ['templates', 'Templates'], ['services', 'Services'], ['quotes', 'Quotes'], ['invoices', 'Invoices'], ['recurring', 'Recurring'], ['expenses', 'Expenses'],
  ['scans', 'Scans'], ['reports', 'Reports'],
];
// What a field login can open (the server enforces this too; this only tidies the menu).
const FIELD_SECTIONS = ['dashboard', 'contacts', 'pipeline', 'jobs', 'projects', 'expenses', 'scans'];
const COLUMNS = {
  contacts: [['name', 'Name'], ['company', 'Company'], ['kind', 'Type'], ['email', 'Email'], ['phone', 'Phone']],
  projects: [['name', 'Name'], ['contactId', 'Client'], ['status', 'Status'], ['progress', 'Steps']],
  templates: [['name', 'Name'], ['steps', 'Steps']],
  quotes: [['number', 'Number'], ['contactId', 'Client'], ['status', 'Status'], ['totalCents', 'Total']],
  invoices: [['number', 'Number'], ['contactId', 'Client'], ['state', 'Status'], ['dueDate', 'Due'], ['balanceCents', 'Balance due']],
  expenses: [['date', 'Date'], ['category', 'Category'], ['vendor', 'Vendor'], ['amountCents', 'Amount']],
  services: [['name', 'Name'], ['unit', 'Unit'], ['unitCents', 'Price']],
  recurring: [['name', 'Name'], ['contactId', 'Client'], ['frequency', 'Every'], ['nextDate', 'Next invoice'], ['status', 'Status']],
};
const LABEL = {
  contacts: r => r.name + (r.company ? ` (${r.company})` : ''),
  projects: r => r.name, templates: r => r.name, jobs: r => r.title, quotes: r => r.number, invoices: r => r.number, recurring: r => r.name,
};

let schema = null;
let token = localStorage.getItem('crmToken');
const cache = {};
let me = null; // { username, role } for the signed-in user

const $ = (s, el = document) => el.querySelector(s);
const money = c => (c == null ? '' : new Intl.NumberFormat(undefined, { style: 'currency', currency: CURRENCY }).format(c / 100));
const todayIso = () => new Date().toISOString().slice(0, 10);

// Builds an element. Text goes in as text nodes, never as HTML.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'readOnly') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) {
    if (k === null || k === undefined || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  return el;
}

function svgIcon(name) {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('class', 'icon');
  s.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', ICONS[name]);
  s.append(p);
  return s;
}

function svgEl(tag, attrs, text) {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
}

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !path.startsWith('/api/login') && !path.startsWith('/api/setup')) {
    token = null; localStorage.removeItem('crmToken'); render(); throw new Error('Please sign in again');
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function refList(coll) {
  if (!cache[coll]) cache[coll] = await api('GET', `/api/${coll}`);
  return cache[coll];
}

function refName(coll, id) {
  if (id == null) return '';
  const rec = (cache[coll] || []).find(r => r.id === id);
  return rec ? LABEL[coll](rec) : `#${id}`;
}

function openModal(title, body, foot) {
  const dlg = $('#dlg');
  dlg.replaceChildren(
    h('div', { class: 'modal-head' }, h('h2', {}, title), h('button', { type: 'button', class: 'ghost', onclick: () => dlg.close() }, 'Close')),
    h('div', { class: 'modal-body' }, body),
    h('div', { class: 'modal-foot' }, foot),
  );
  dlg.showModal();
  return dlg;
}

// ---------- theme and branding ----------

function setTheme(t) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem('crmTheme', t);
  $('#theme').textContent = t === 'dark' ? 'Light mode' : 'Dark mode';
}

function applyBranding(b) {
  const accent = b.accent || '#5B5BD6';
  const root = document.documentElement.style;
  root.setProperty('--accent', accent);
  root.setProperty('--accent-soft', `${accent}1F`);
  const logo = b.logo || 'logo.svg';
  $('#brand-logo').src = logo;
  $('#brand-name').textContent = b.businessName || 'Hearthside';
  document.title = b.businessName || 'Hearthside';
}

// ---------- sign in ----------

async function renderAuth(st) {
  applyBranding(st);
  const err = h('p', { class: 'error' });
  const user = h('input', { name: 'username', autocomplete: 'username', required: true, minLength: 3 });
  const pass = h('input', { name: 'password', type: 'password', autocomplete: st.configured ? 'current-password' : 'new-password', required: true, minLength: 10 });
  const form = h('form', {
    class: 'card auth-card',
    onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      try {
        const out = await api('POST', st.configured ? '/api/login' : '/api/setup', { username: user.value, password: pass.value });
        token = out.token; me = null;
        if (st.configured && (await api('GET', '/api/me')).role === 'customer') {
          // Customers have their own page; end this session and send them there.
          await api('POST', '/api/logout').catch(() => {});
          token = null; throw new Error('Customers sign in on the client sign-in page.');
        }
        localStorage.setItem('crmToken', token);
        location.hash = '#/dashboard'; render();
      } catch (ex) { err.textContent = ex.message; }
    },
  },
    h('div', { class: 'auth-brand' }, h('img', { src: st.logo || 'logo.svg', alt: '', width: 44, height: 44 }), h('span', {}, st.businessName || 'Hearthside')),
    h('h1', {}, st.configured ? 'Sign in' : 'Create the owner account'),
    !st.configured && h('p', { class: 'muted' }, 'First run: choose a username and a password of at least 10 characters. There is no reset, so keep it safe.'),
    h('label', {}, h('span', {}, 'Username'), user),
    h('label', {}, h('span', {}, 'Password'), pass),
    err,
    h('button', { type: 'submit' }, st.configured ? 'Sign in' : 'Create account'),
    st.configured && h('p', { class: 'muted' }, 'Customer? ', h('a', { href: 'client.html' }, 'Sign in to your account')),
  );
  $('#auth').replaceChildren(h('div', { class: 'auth-wrap' }, form));
  $('#auth').hidden = false;
}

// ---------- dashboard ----------

// Percentage change text. invert = true when a fall is good (costs).
function delta(now, before, invert = false) {
  if (!before) return h('span', { class: 'delta muted' }, 'No figure last month');
  const pct = Math.round(((now - before) / before) * 100);
  const good = invert ? pct <= 0 : pct >= 0;
  return h('span', { class: `delta ${good ? 'good' : 'bad'}` }, `${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct)}% from last month`);
}

function lineChart(months) {
  const W = 640, H = 240, P = 28;
  const max = Math.max(1, ...months.flatMap(x => [x.incomeCents, x.expenseCents]));
  const x = i => P + (i * (W - 2 * P)) / 11;
  const y = v => H - P - (v / max) * (H - 2 * P);
  const pts = key => months.map((mo, i) => `${x(i)},${y(mo[key])}`).join(' ');
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': 'Income and costs by month' });
  for (const f of [0, 0.5, 1]) svg.append(svgEl('line', { x1: P, x2: W - P, y1: y(max * f), y2: y(max * f), class: 'grid' }));
  svg.append(svgEl('polyline', { points: pts('expenseCents'), class: 'line cost' }), svgEl('polyline', { points: pts('incomeCents'), class: 'line income' }));
  months.forEach((mo, i) => svg.append(svgEl('text', { x: x(i), y: H - 6, class: 'axis', 'text-anchor': 'middle' }, MONTHS[i])));
  return svg;
}

function jobsTable(list) {
  return h('div', { class: 'table-wrap' }, h('table', {},
    h('tbody', {}, list.map(j => h('tr', { class: 'click', onclick: () => openForm('jobs', j) },
      h('td', {}, j.title),
      h('td', { class: 'muted' }, refName('contacts', j.contactId)),
      h('td', {}, h('span', { class: `pill ${j.status}` }, j.status.replace('_', ' '))),
      h('td', { class: 'num' }, j.amountCents ? money(j.amountCents) : ''))))));
}

// Field workers see their jobs and the pipeline; quotes, invoices and reports belong to the office.
async function viewFieldHome(main) {
  const [jobs, pipe] = await Promise.all([api('GET', '/api/jobs'), api('GET', '/api/pipeline'), refList('contacts')]);
  const open = jobs.filter(j => j.status === 'open' || j.status === 'in_progress');
  main.replaceChildren(
    h('section', { class: 'card' }, h('div', { class: 'panel-head' }, h('h2', {}, 'Open jobs')),
      open.length ? jobsTable(open) : h('p', { class: 'muted' }, 'No open jobs.')),
    h('section', { class: 'card' }, h('div', { class: 'panel-head' }, h('h2', {}, 'Pipeline')), pipelineDonut(pipe)));
}

async function viewDashboard(main) {
  if (me && me.role === 'field') return viewFieldHome(main);
  const now = new Date(), year = now.getFullYear(), m = now.getMonth();
  const [d, r, jobs, pipe, invoices] = await Promise.all([
    api('GET', '/api/dashboard'), api('GET', `/api/reports/profit?year=${year}`), api('GET', '/api/jobs'), refList('contacts'),
    api('GET', '/api/pipeline'), api('GET', '/api/invoices'),
  ]).then(([a, b, c, , e, f]) => [a, b, c, e, f]);
  const payments = invoices.flatMap(inv => (inv.payments || []).map(p => ({ ...p, number: inv.number, who: refName('contacts', inv.contactId) || 'No client' })))
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 6);
  const cur = r.months[m], prev = m > 0 ? r.months[m - 1] : { incomeCents: 0, expenseCents: 0 };
  const open = jobs.filter(j => j.status === 'open' || j.status === 'in_progress').slice(0, 8);
  const stat = (label, value, note, cls = '') => h('div', { class: `card stat-card ${cls}` },
    h('div', { class: 'stat-label' }, label), h('div', { class: 'stat-value' }, value), note);
  main.replaceChildren(
    h('div', { class: 'stats' },
      stat('Revenue this month', money(cur.incomeCents), delta(cur.incomeCents, prev.incomeCents), 'hero'),
      stat('Costs this month', money(cur.expenseCents), delta(cur.expenseCents, prev.expenseCents, true)),
      stat('Owed to you', money(d.receivableCents), d.overdueCount
        ? h('span', { class: 'delta bad' }, `${d.overdueCount} overdue, ${money(d.overdueCents)}`)
        : h('span', { class: 'delta muted' }, 'Nothing overdue')),
      stat('Profit this month', money(cur.profitCents), h('span', { class: 'delta muted' }, `${d.openJobs} open jobs`))),
    h('div', { class: 'dash-grid' },
      h('div', { class: 'dash-col' },
        h('section', { class: 'card' },
          h('div', { class: 'panel-head' }, h('h2', {}, `Income and costs, ${year}`)),
          lineChart(r.months),
          h('div', { class: 'legend' }, h('span', { class: 'key' }, 'Income'), h('span', { class: 'key cost' }, 'Costs'))),
        h('section', { class: 'card' },
          h('div', { class: 'panel-head' }, h('h2', {}, 'Open jobs')),
          open.length ? jobsTable(open) : h('p', { class: 'muted' }, 'No open jobs.'))),
      h('div', { class: 'dash-col' },
        h('section', { class: 'card' },
          h('div', { class: 'panel-head' }, h('h2', {}, 'Pipeline')),
          pipelineDonut(pipe)),
        h('section', { class: 'card' },
          h('div', { class: 'panel-head' }, h('h2', {}, 'Recent payments')),
          paymentList(payments)))));
}

// Customers by pipeline stage, as a ring with a legend. Colours come from the stage order in CSS.
function pipelineDonut(stages) {
  const R = 58, C = 2 * Math.PI * R;
  const total = stages.reduce((s, st) => s + st.contacts.length, 0);
  let acc = 0;
  const segs = stages.map((st, i) => {
    const len = total ? (st.contacts.length / total) * C : 0;
    const el = svgEl('circle', { cx: 80, cy: 80, r: R, fill: 'none', 'stroke-width': 18,
      'stroke-dasharray': `${len} ${C}`, 'stroke-dashoffset': -acc, class: `seg s${i}` });
    acc += len;
    return el;
  });
  const svg = svgEl('svg', { viewBox: '0 0 160 160', class: 'donut', role: 'img', 'aria-label': `${total} customers` });
  const ring = svgEl('g', { transform: 'rotate(-90 80 80)' });
  ring.append(svgEl('circle', { cx: 80, cy: 80, r: R, fill: 'none', 'stroke-width': 18, class: 'track' }), ...segs);
  svg.append(ring,
    svgEl('text', { x: 80, y: 84, 'text-anchor': 'middle', class: 'donut-total' }, String(total)),
    svgEl('text', { x: 80, y: 102, 'text-anchor': 'middle', class: 'donut-sub' }, 'customers'));
  const legend = h('ul', { class: 'donut-legend' }, stages.map((st, i) =>
    h('li', {}, h('span', { class: `dot s${i}` }), h('span', {}, st.label), h('span', { class: 'num' }, String(st.contacts.length)))));
  return h('div', { class: 'donut-wrap' }, svg, legend);
}

function paymentList(list) {
  if (!list.length) return h('p', { class: 'muted' }, 'No payments yet.');
  return h('ul', { class: 'pay-list' }, list.map(p => h('li', { class: 'pay-row' },
    h('div', {}, h('strong', {}, p.who), h('div', { class: 'muted' }, `${p.number} · ${p.date}`)),
    h('span', { class: 'num good' }, money(p.amountCents)))));
}

// ---------- reports ----------

// Downloads a CSV export for the chosen dates. Fetched with the token, so it is a Blob, not a plain link.
async function downloadExport(kind, from, to) {
  const res = await fetch(`/api/export/${kind}?from=${from}&to=${to}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Export failed (${res.status})`);
  const url = URL.createObjectURL(await res.blob());
  const a = h('a', { href: url, download: `${kind}-${from}-to-${to}.csv` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Downloads a quote or invoice as a PDF (the browser can print it from there).
async function downloadPdf(coll, rec, query = '') {
  const res = await fetch(`/api/${coll}/${rec.id}/pdf${query}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`PDF failed (${res.status})`);
  const url = URL.createObjectURL(await res.blob());
  const a = h('a', { href: url, download: `${rec.number}${query ? '-contract' : ''}.pdf` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Export buttons: each record type as a CSV for the same date range as the P&L.
function exportsView(box) {
  const today = todayIso();
  const from = h('input', { type: 'date', value: `${today.slice(0, 4)}-01-01` });
  const to = h('input', { type: 'date', value: today });
  const err = h('p', { class: 'error' });
  const kinds = [['invoices', 'Invoices'], ['quotes', 'Quotes'], ['payments', 'Payments received'], ['tax', 'Tax collected'], ['expenses', 'Expenses'], ['jobs', 'Jobs'], ['contacts', 'Contacts']];
  box.append(h('h2', { class: 'section' }, 'Export to CSV'),
    h('div', { class: 'toolbar' }, h('label', { class: 'inline-label' }, h('span', {}, 'From')), from,
      h('label', { class: 'inline-label' }, h('span', {}, 'To')), to),
    h('div', { class: 'export-grid' }, kinds.map(([k, label]) => h('button', { type: 'button', class: 'ghost', onclick: async () => {
      err.textContent = '';
      try { await downloadExport(k, from.value, to.value); } catch (ex) { err.textContent = ex.message; }
    } }, label))),
    err);
}

// Standard P&L statement for any date range.
async function plStatementView(box) {
  const today = todayIso();
  const from = h('input', { type: 'date', value: `${today.slice(0, 4)}-01-01` });
  const to = h('input', { type: 'date', value: today });
  const out = h('div', {});
  async function show() {
    try {
      const r = await api('GET', `/api/reports/pl?from=${from.value}&to=${to.value}`);
      const lines = r.expenseLines.map(l => h('tr', {}, h('td', { class: 'indent' }, l.category), h('td', { class: 'num' }, money(l.cents))));
      out.replaceChildren(h('div', { class: 'table-wrap' }, h('table', {},
        h('tbody', {},
          h('tr', { class: 'group' }, h('th', {}, 'Income'), h('th', { class: 'num' }, money(r.incomeCents))),
          h('tr', { class: 'group' }, h('th', {}, 'Expenses'), h('th', { class: 'num' }, '')),
          lines.length ? lines : h('tr', {}, h('td', { class: 'indent muted' }, 'No expenses in this period'), h('td', {})),
          h('tr', {}, h('th', {}, 'Total expenses'), h('th', { class: 'num' }, money(r.expenseCents))),
          h('tr', { class: 'group' }, h('th', {}, 'Net profit'), h('th', { class: `num ${r.netProfitCents < 0 ? 'bad' : 'good'}` }, money(r.netProfitCents))),
        ))));
    } catch (e) { out.replaceChildren(h('p', { class: 'error' }, e.message)); }
  }
  from.addEventListener('change', show);
  to.addEventListener('change', show);
  box.append(h('h2', { class: 'section' }, 'Profit and loss statement'),
    h('div', { class: 'toolbar' }, h('label', { class: 'inline-label' }, h('span', {}, 'From')), from,
      h('label', { class: 'inline-label' }, h('span', {}, 'To')), to), out);
  await show();
}

// Sales tax by month, from the invoices issued in the chosen dates.
async function taxView(box) {
  const today = todayIso();
  const from = h('input', { type: 'date', value: `${today.slice(0, 4)}-01-01` });
  const to = h('input', { type: 'date', value: today });
  const out = h('div', {});
  async function show() {
    try {
      const r = await api('GET', `/api/reports/tax?from=${from.value}&to=${to.value}`);
      out.replaceChildren(
        h('div', { class: 'table-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Month'), h('th', { class: 'num' }, 'Sales'), h('th', { class: 'num' }, 'Tax collected'))),
          h('tbody', {}, r.periods.map(p => h('tr', {}, h('td', {}, p.period), h('td', { class: 'num' }, money(p.salesCents)), h('td', { class: 'num' }, money(p.taxCents))))),
          h('tfoot', {}, h('tr', {}, h('th', {}, 'Total'), h('th', { class: 'num' }, money(r.salesCents)), h('th', { class: 'num' }, money(r.taxCents)))))),
        r.periods.length ? '' : h('p', { class: 'muted' }, 'No tax collected in these dates.'));
    } catch (e) { out.replaceChildren(h('p', { class: 'error' }, e.message)); }
  }
  from.addEventListener('change', show);
  to.addEventListener('change', show);
  box.append(h('h2', { class: 'section' }, 'Tax collected'),
    h('p', { class: 'muted' }, 'Tax on invoices you have issued, by the month they were issued. Drafts and void invoices are left out.'),
    h('div', { class: 'toolbar' }, h('label', { class: 'inline-label' }, h('span', {}, 'From')), from,
      h('label', { class: 'inline-label' }, h('span', {}, 'To')), to), out);
  await show();
}

async function viewReports(main) {
  const year = new Date().getFullYear();
  const body = h('div');
  async function load(y) {
    const r = await api('GET', `/api/reports/profit?year=${y}`);
    const rows = r.months.map(m => h('tr', {},
      h('td', {}, m.month), h('td', { class: 'num' }, money(m.incomeCents)),
      h('td', { class: 'num' }, money(m.expenseCents)), h('td', { class: 'num' }, money(m.profitCents))));
    const cats = Object.entries(r.byCategory).sort((a, b) => b[1] - a[1]).map(([c, v]) => h('tr', {}, h('td', {}, c), h('td', { class: 'num' }, money(v))));
    body.replaceChildren(
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'Month'), h('th', { class: 'num' }, 'Income'), h('th', { class: 'num' }, 'Expenses'), h('th', { class: 'num' }, 'Profit'))),
        h('tbody', {}, rows),
        h('tfoot', {}, h('tr', {}, h('th', {}, 'Total'), h('th', { class: 'num' }, money(r.totalIncomeCents)), h('th', { class: 'num' }, money(r.totalExpenseCents)), h('th', { class: 'num' }, money(r.totalProfitCents)))),
      )),
      h('h2', { class: 'section' }, 'Expenses by category'),
      cats.length ? h('div', { class: 'table-wrap' }, h('table', {}, h('tbody', {}, cats))) : h('p', { class: 'muted' }, 'No expenses recorded this year.'),
      h('p', { class: 'muted' }, 'Income is counted when a payment is recorded against an invoice (cash basis).'),
    );
  }
  const yearIn = h('input', { type: 'number', value: year, min: 2000, max: 2100, class: 'year-input' });
  yearIn.addEventListener('change', () => load(yearIn.value).catch(e => body.replaceChildren(h('p', { class: 'error' }, e.message))));
  const box = h('div', {});
  main.replaceChildren(h('h2', {}, 'Monthly profit'), h('div', { class: 'toolbar' }, h('label', { class: 'inline-label' }, h('span', {}, 'Year')), yearIn), body, box);
  await load(year);
  await plStatementView(box);
  await taxView(box);
  exportsView(box);
}

// ---------- lists ----------

function cellText(key, r) {
  switch (key) {
    case 'contactId': return refName('contacts', r.contactId);
    case 'tasks': return r.tasks && r.tasks.length ? `${r.tasks.filter(t => t.done).length}/${r.tasks.length}` : '';
    case 'progress': return r.steps && r.steps.length ? `${r.steps.filter(s => s.status === 'done').length}/${r.steps.length} done` : '';
    case 'steps': return `${(r.steps || []).length} steps`;
    case 'state': return h('span', { class: `pill ${r.state}` }, r.state.replace('_', ' '));
    case 'status': return h('span', { class: `pill ${r.status}` }, r.status.replace('_', ' '));
    default:
      if (/Cents$/.test(key)) return money(r[key]);
      return r[key] == null ? '' : String(r[key]);
  }
}

async function viewList(main, coll, q = '') {
  await refList('contacts');
  const title = schema[coll].label;
  const table = h('div', { class: 'table-wrap' });
  async function loadRows(query) {
    const rows = await api('GET', `/api/${coll}?q=${encodeURIComponent(query)}`);
    const tbody = h('tbody', {}, rows.map(r => h('tr', { class: 'click', onclick: () => openForm(coll, r) },
      COLUMNS[coll].map(([k]) => h('td', { class: /Cents$/.test(k) ? 'num' : '' }, cellText(k, r))))));
    table.replaceChildren(h('table', {},
      h('thead', {}, h('tr', {}, COLUMNS[coll].map(([k, label]) => h('th', { class: /Cents$/.test(k) ? 'num' : '' }, label)))),
      tbody));
    if (!rows.length) table.append(h('p', { class: 'muted' }, query ? 'Nothing matches that search.' : `No ${title.toLowerCase()} yet. Use the button above to add one.`));
  }
  let timer;
  const search = h('input', { type: 'search', placeholder: `Search ${title.toLowerCase()}`, value: q,
    oninput: e => { clearTimeout(timer); timer = setTimeout(() => loadRows(e.target.value.trim()).catch(err => alert(err.message)), 200); } });
  main.replaceChildren(
    h('div', { class: 'toolbar' }, search, h('span', { class: 'spacer' }), h('button', { type: 'button', onclick: () => openForm(coll, null) }, `New ${title.toLowerCase().replace(/s$/, '')}`)),
    table,
  );
  await loadRows(q);
}

// ---------- jobs board ----------

async function viewBoard(main) {
  const [jobs] = await Promise.all([api('GET', '/api/jobs'), refList('contacts')]);
  const cols = [['open', 'Open'], ['in_progress', 'In progress'], ['done', 'Done']];
  main.replaceChildren(
    h('div', { class: 'toolbar' }, h('span', { class: 'spacer' }), h('button', { type: 'button', onclick: () => openForm('jobs', null) }, 'New job')),
    h('div', { class: 'board' }, cols.map(([key, label]) => {
      const items = jobs.filter(j => j.status === key);
      return h('section', { class: 'column' },
        h('div', { class: 'column-head' }, h('span', {}, label), h('span', { class: 'count' }, String(items.length))),
        items.map(j => h('button', { type: 'button', class: 'job-card', onclick: () => openForm('jobs', j) },
          h('strong', {}, j.title),
          h('span', { class: 'muted' }, refName('contacts', j.contactId) || 'No client'),
          h('span', { class: 'job-meta' }, h('span', {}, j.dueDate ? `Due ${j.dueDate}` : ''), h('span', {}, j.amountCents ? money(j.amountCents) : '')))));
    })));
}

// ---------- pipeline: contact to contract to paid ----------

async function viewPipeline(main) {
  const stages = await api('GET', '/api/pipeline');
  main.replaceChildren(
    h('p', { class: 'muted' }, 'Each customer sits at the furthest step reached: quote, contract (accepted quote), job, invoice, then paid.'),
    h('div', { class: 'board' }, stages.map(st => h('section', { class: 'column' },
      h('div', { class: 'column-head' }, h('span', {}, st.label), h('span', { class: 'count' }, String(st.contacts.length))),
      st.contacts.map(c => h('div', { class: 'job-card' },
        h('strong', {}, c.name),
        h('span', { class: 'muted' }, c.company || 'No company')))))));
}

// ---------- scans: photos and PDFs stored for customers ----------

function readAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('Could not read that file'));
    r.readAsDataURL(file);
  });
}

// Files are fetched with the token, so they come back as a Blob.
async function attachmentBlob(a) {
  const res = await fetch(`/api/attachments/${a.id}/file`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Could not open ${a.name} (${res.status})`);
  return res.blob();
}

function scanCard(a) {
  const thumb = h('div', { class: 'scan-thumb' }, a.mime === 'application/pdf' ? h('span', { class: 'pdf-badge' }, 'PDF') : h('span', { class: 'muted' }, 'Loading…'));
  if (a.mime !== 'application/pdf') {
    attachmentBlob(a).then(b => readAsDataUrl(b)).then(src => thumb.replaceChildren(h('img', { src, alt: a.name })))
      .catch(() => thumb.replaceChildren(h('span', { class: 'muted' }, 'Preview unavailable')));
  }
  return h('article', { class: 'scan-card card' },
    thumb,
    h('strong', {}, a.name),
    h('span', { class: 'muted' }, `${refName('contacts', a.contactId) || 'No client'} · ${a.createdAt.slice(0, 10)}`),
    h('div', { class: 'line-actions' },
      h('button', { type: 'button', class: 'ghost', onclick: async () => {
        try {
          const url = URL.createObjectURL(await attachmentBlob(a));
          const link = h('a', { href: url, download: a.name });
          document.body.append(link); link.click(); link.remove();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (ex) { alert(ex.message); }
      } }, 'Open'),
      h('button', { type: 'button', class: 'danger', onclick: async () => {
        if (!confirm(`Delete ${a.name}? This cannot be undone.`)) return;
        try { await api('DELETE', `/api/attachments/${a.id}`); render(); } catch (ex) { alert(ex.message); }
      } }, 'Delete')));
}

async function viewScans(main) {
  const [files, contacts] = await Promise.all([api('GET', '/api/attachments'), refList('contacts')]);
  const file = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp,application/pdf' });
  const who = h('select', {}, h('option', { value: '' }, 'No client'),
    contacts.map(c => h('option', { value: c.id }, LABEL.contacts(c))));
  const err = h('p', { class: 'error' });
  const upload = h('button', { type: 'button', onclick: async () => {
    err.textContent = '';
    const f = file.files[0];
    if (!f) { err.textContent = 'Choose a file first.'; return; }
    if (f.size > 6 * 1024 * 1024) { err.textContent = 'Files must be under 6 MB.'; return; }
    try {
      const dataUrl = await readAsDataUrl(f);
      await api('POST', '/api/attachments', { name: f.name, mime: f.type, data: dataUrl.split(',')[1], contactId: who.value ? Number(who.value) : null });
      render();
    } catch (ex) { err.textContent = ex.message; }
  } }, 'Upload');
  main.replaceChildren(
    h('section', { class: 'card' }, h('h2', {}, 'Add a scan'),
      h('p', { class: 'hint' }, 'JPEG, PNG or WebP photos and scans, up to 6 MB. Choose the client it belongs to, if any.'),
      h('div', { class: 'toolbar' }, file, who, upload), err),
    files.length
      ? h('div', { class: 'scan-grid' }, files.map(scanCard))
      : h('p', { class: 'muted' }, 'No scans yet. Add one above, or take a photo on the Android app.'));
}

// ---------- customer portal ----------

// Downloads a file that needs the token (PDFs from the portal).
async function downloadFile(path, name) {
  const res = await fetch(path, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  const url = URL.createObjectURL(await res.blob());
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// One project in the portal: its progress bar and the steps, with the current one named.
function projectCard(x) {
  const steps = x.steps || [];
  const done = steps.filter(s => s.status === 'done').length;
  const pct = steps.length ? Math.round((done / steps.length) * 100) : 0;
  const fill = h('div', { class: 'bar-fill' });
  fill.style.width = `${pct}%`;
  const cur = steps.find(s => s.status === 'current');
  return h('div', { class: 'proj' },
    h('div', { class: 'proj-head' }, h('strong', {}, x.name), h('span', { class: `pill ${x.status}` }, x.status.replace('_', ' '))),
    x.description ? h('p', { class: 'muted' }, x.description) : null,
    steps.length ? h('div', {},
      h('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct, 'aria-label': `${x.name} progress` }, fill),
      h('p', { class: 'muted' }, `${done} of ${steps.length} steps done${cur ? ` · now: ${cur.title}` : ''}`),
      h('ol', { class: 'steps-list' }, steps.map(s => h('li', { class: s.status }, s.title, ' ',
        h('span', { class: 'muted' }, s.status === 'done' ? 'done' : s.status === 'current' ? 'in progress' : ''))))) : null,
    x.tasks.length ? h('p', { class: 'muted' }, `${x.tasks.filter(t => t.done).length} of ${x.tasks.length} tasks done`) : null);
}

// A customer's own work: quotes (sign and download), invoices (download), projects and jobs.
async function viewPortal(main) {
  const p = await api('GET', '/api/portal');
  const card = (title, body) => h('section', { class: 'card section' }, h('h2', {}, title), body);
  const none = text => h('p', { class: 'muted' }, text);
  const quotes = p.quotes.length
    ? h('div', { class: 'table-wrap' }, h('table', {}, h('tbody', {}, p.quotes.map(q => h('tr', {},
        h('td', {}, q.number),
        h('td', {}, h('span', { class: `pill ${q.status}` }, q.signedAt ? 'signed' : q.status)),
        h('td', { class: 'num' }, money(q.totalCents)),
        h('td', { class: 'muted' }, q.validUntil ? `Valid until ${q.validUntil}` : ''),
        h('td', {}, h('div', { class: 'line-actions' },
          h('button', { type: 'button', class: 'ghost', onclick: () => downloadFile(`/api/portal/quotes/${q.id}/pdf`, `${q.number}.pdf`).catch(e => alert(e.message)) }, q.signedAt ? 'Signed copy' : 'PDF'),
          !q.signedAt && q.status !== 'declined' && q.signature === 'customer signs'
            ? h('button', { type: 'button', onclick: () => signDialog(q, `/api/portal/quotes/${q.id}/sign`, () => render()) }, 'Sign')
            : null))))))) : none('No quotes yet.');
  const invoices = p.invoices.length
    ? h('div', { class: 'table-wrap' }, h('table', {}, h('tbody', {}, p.invoices.map(i => h('tr', {},
        h('td', {}, i.number),
        h('td', {}, h('span', { class: `pill ${i.state}` }, i.state.replace('_', ' '))),
        h('td', { class: 'muted' }, i.dueDate ? `Due ${i.dueDate}` : ''),
        h('td', { class: 'num' }, `${money(i.balanceCents)} due`),
        h('td', {}, h('button', { type: 'button', class: 'ghost', onclick: () => downloadFile(`/api/portal/invoices/${i.id}/pdf`, `${i.number}.pdf`).catch(e => alert(e.message)) }, 'PDF')))))))
    : none('No invoices yet.');
  const projects = p.projects.length ? p.projects.map(projectCard) : none('No projects yet.');
  const jobs = p.jobs.length
    ? h('div', { class: 'table-wrap' }, h('table', {}, h('tbody', {}, p.jobs.map(j => h('tr', {},
        h('td', {}, j.title),
        h('td', {}, h('span', { class: `pill ${j.status}` }, j.status.replace('_', ' '))),
        h('td', { class: 'muted' }, j.dueDate ? `Due ${j.dueDate}` : ''),
        h('td', { class: 'num' }, j.amountCents ? money(j.amountCents) : ''))))))
    : none('No jobs yet.');
  const b = p.business;
  main.replaceChildren(
    h('div', { class: 'portal-head' }, h('h2', {}, `Hello, ${p.contact.name}`),
      h('p', { class: 'muted' }, `Your projects, quotes and invoices with ${b.businessName}.`)),
    card('Quotes', quotes),
    card('Invoices', invoices),
    card('Projects', projects),
    card('Jobs', jobs),
    passwordCard(),
    h('p', { class: 'muted section' }, [b.businessName, b.phone, b.email].filter(Boolean).join(' · ')));
}

// ---------- settings ----------

async function viewSettings(main) {
  const b = await api('GET', '/api/settings');
  if (!me) me = await api('GET', '/api/me');
  const sm = b.smtp || {};
  let logo = b.logo;
  const err = h('p', { class: 'error' });
  const ok = h('p', { class: 'ok' });
  const preview = h('img', { class: 'logo-preview', alt: '', src: logo || 'logo.svg' });
  const name = h('input', { value: b.businessName, maxLength: 60 });
  const accent = h('input', { type: 'color', value: b.accent });
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/svg+xml' });
  file.addEventListener('change', () => {
    const f = file.files[0];
    if (!f) return;
    if (f.size > 200 * 1024) { err.textContent = 'Logo must be under 200 KB.'; file.value = ''; return; }
    const reader = new FileReader();
    reader.onload = () => { logo = reader.result; preview.src = logo; err.textContent = ''; };
    reader.readAsDataURL(f);
  });
  const reset = h('button', { type: 'button', class: 'ghost', onclick: () => { logo = ''; file.value = ''; preview.src = 'logo.svg'; } }, 'Use default logo');

  const smtpHost = h('input', { value: sm.host || '', placeholder: 'smtp.example.com' });
  const smtpPort = h('input', { type: 'number', value: sm.port || 587, min: 1, max: 65535 });
  const smtpSecure = h('input', { type: 'checkbox', checked: !!sm.secure });
  const smtpUser = h('input', { value: sm.user || '', autocomplete: 'off' });
  const smtpPass = h('input', { type: 'password', autocomplete: 'new-password', placeholder: sm.hasPassword ? 'Saved (leave blank to keep)' : '' });
  const smtpFrom = h('input', { value: sm.from || '', placeholder: 'billing@yourbusiness.com' });

  const info = {};
  const fld = (key, label, multi) => {
    const el = h(multi ? 'textarea' : 'input', { rows: multi ? 3 : undefined, maxLength: 500 });
    el.value = b[key] || '';
    info[key] = el;
    return h('label', {}, h('span', {}, label), el);
  };
  const collectInfo = () => Object.fromEntries(Object.entries(info).map(([k, el]) => [k, el.value.trim()]));

  const save = h('button', { type: 'button', onclick: async () => {
    err.textContent = ''; ok.textContent = '';
    try {
      const out = await api('PUT', '/api/settings', {
        ...collectInfo(), businessName: name.value.trim(), logo, accent: accent.value,
        smtp: { host: smtpHost.value.trim(), port: Number(smtpPort.value) || 587, secure: smtpSecure.checked,
          user: smtpUser.value.trim(), pass: smtpPass.value, from: smtpFrom.value.trim() },
      });
      applyBranding(out);
      smtpPass.value = '';
      ok.textContent = 'Saved.';
    } catch (ex) { err.textContent = ex.message; }
  } }, 'Save settings');

  main.replaceChildren(
    h('section', { class: 'card settings' },
      h('h2', {}, 'Branding'),
      h('div', { class: 'logo-row' }, preview, h('div', {},
        file,
        h('div', { class: 'hint' }, 'PNG, JPEG, WebP or SVG, under 200 KB. Shown in the sidebar, the sign-in screen and the browser tab.'),
        reset)),
      h('label', {}, h('span', {}, 'Business name'), name),
      h('label', {}, h('span', {}, 'Accent colour'), accent)),
    h('section', { class: 'card settings section' },
      h('h2', {}, 'Business information'),
      h('p', { class: 'hint' }, 'Printed on quotes and invoices you send by email.'),
      h('div', { class: 'form-grid' },
        fld('address', 'Address', true),
        fld('phone', 'Phone'),
        fld('email', 'Email'),
        fld('website', 'Website'),
        fld('taxId', 'Tax or ABN number'),
        fld('footer', 'Footer note', true))),
    h('section', { class: 'card settings section' },
      h('h2', {}, 'Email'),
      h('p', { class: 'hint' }, 'Used to send quotes and invoices to customers. Use your mail provider’s SMTP details (an app password if it asks for one).'),
      h('div', { class: 'form-grid' },
        h('label', {}, h('span', {}, 'SMTP server'), smtpHost),
        h('label', {}, h('span', {}, 'Port'), smtpPort),
        h('label', {}, h('span', {}, 'User'), smtpUser),
        h('label', {}, h('span', {}, 'Password'), smtpPass),
        h('label', {}, h('span', {}, 'From address'), smtpFrom),
        h('label', { class: 'check' }, smtpSecure, h('span', { class: 'check-text' }, 'Use TLS from the start (port 465)'))),
      h('p', { class: 'hint' }, 'Leave the server blank to turn email off.')),
    h('div', { class: 'settings-foot' }, err, ok, save));
  if (me.role !== 'owner') {
    main.querySelectorAll('input, select, textarea, button').forEach(el => { el.disabled = true; });
    main.prepend(h('p', { class: 'hint' }, 'Only the owner can change these settings.'));
  }
  main.append(passwordCard());
  if (me.role === 'owner') main.append(await teamCard(), backupCard());
  main.append(aboutCard((await api('GET', '/api/status')).version));
}

// About Hearthside: version, the website and source links, and the licence.
function aboutCard(version) {
  const link = (href, label) => h('a', { href, target: '_blank', rel: 'noopener' }, label);
  return h('section', { class: 'card settings section about' },
    h('h2', {}, 'About Hearthside'),
    h('p', {}, `Version ${version}. A small business CRM you run on your own server: customers, jobs, projects, quotes, contracts, invoices, expenses, scans and reports.`),
    h('ul', { class: 'about-links' },
      h('li', {}, 'Website: ', link('https://hearthside.joelvwebb.com', 'hearthside.joelvwebb.com')),
      h('li', {}, 'User manual: ', link('https://hearthside.joelvwebb.com/manual.html', 'hearthside.joelvwebb.com/manual.html')),
      h('li', {}, 'Source code and issues: ', link('https://github.com/joelvwebb/hearthside', 'github.com/joelvwebb/hearthside'))),
    h('details', {},
      h('summary', {}, 'Licence: MIT'),
      h('pre', { class: 'licence' }, MIT_LICENCE)));
}

const MIT_LICENCE = `MIT License

Copyright (c) 2026 joelvwebb

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

function passwordCard() {
  const cur = h('input', { type: 'password', autocomplete: 'current-password' });
  const nw = h('input', { type: 'password', autocomplete: 'new-password', minLength: 10 });
  const err = h('p', { class: 'error' });
  const ok = h('p', { class: 'ok' });
  return h('section', { class: 'card settings section' },
    h('h2', {}, 'Your password'),
    h('div', { class: 'form-grid' },
      h('label', {}, h('span', {}, 'Current password'), cur),
      h('label', {}, h('span', {}, 'New password (at least 10 characters)'), nw)),
    h('div', { class: 'settings-foot' }, err, ok, h('button', { type: 'button', onclick: async () => {
      err.textContent = ''; ok.textContent = '';
      try {
        await api('POST', '/api/me/password', { current: cur.value, password: nw.value });
        cur.value = ''; nw.value = ''; ok.textContent = 'Password changed.';
      } catch (ex) { err.textContent = ex.message; }
    } }, 'Change password')));
}

// Owners add, change and remove logins. Roles: owner, office, field, customer (a customer login is tied to one client).
async function teamCard() {
  const [users, contacts] = await Promise.all([api('GET', '/api/users'), refList('contacts')]);
  const err = h('p', { class: 'error' });
  const roleOf = sel => h('select', {}, ['owner', 'office', 'field', 'customer'].map(x => h('option', { value: x, selected: x === sel }, x)));
  const clientOf = sel => h('select', {}, h('option', { value: '' }, 'Choose a client…'),
    contacts.filter(c => c.kind !== 'vendor').map(c => h('option', { value: c.id, selected: c.id === sel }, LABEL.contacts(c))));
  const rows = users.map(u => {
    const role = roleOf(u.role);
    const client = clientOf(u.contactId);
    client.disabled = u.role !== 'customer';
    const send = body => api('PUT', `/api/users/${u.id}`, body).then(() => { err.textContent = 'Saved.'; }).catch(ex => { err.textContent = ex.message; });
    role.addEventListener('change', async () => {
      err.textContent = '';
      if (role.value === 'customer' && !client.value) {
        err.textContent = 'Choose the client this customer login is for.';
        role.value = u.role; return;
      }
      client.disabled = role.value !== 'customer';
      await send(role.value === 'customer' ? { role: role.value, contactId: Number(client.value) } : { role: role.value });
    });
    client.addEventListener('change', () => { if (client.value) send({ contactId: Number(client.value) }); });
    const del = h('button', { type: 'button', class: 'danger', onclick: async () => {
      if (!confirm(`Remove ${u.username}? They will be signed out.`)) return;
      err.textContent = '';
      try { await api('DELETE', `/api/users/${u.id}`); render(); } catch (ex) { err.textContent = ex.message; }
    } }, 'Remove');
    return h('tr', {}, h('td', {}, u.username + (u.username === me.username ? ' (you)' : '')), h('td', {}, role), h('td', {}, client), h('td', {}, u.username === me.username ? '' : del));
  });
  const nu = h('input', { autocomplete: 'off' });
  const np = h('input', { type: 'password', autocomplete: 'new-password', minLength: 10 });
  const nr = roleOf('field');
  const nc = clientOf('');
  nc.disabled = true;
  nr.addEventListener('change', () => { nc.disabled = nr.value !== 'customer'; });
  return h('section', { class: 'card settings section' },
    h('h2', {}, 'Team'),
    h('p', { class: 'hint' }, 'Owner: everything. Office: customers, quotes, invoices, payments and reports. Field: contacts, jobs, expenses and scans only. Customer: its own projects, quotes and invoices in the portal, and signing its own quotes.'),
    h('div', { class: 'table-wrap' }, h('table', {}, h('tbody', {}, rows))),
    h('h3', {}, 'Add a person'),
    h('div', { class: 'form-grid' },
      h('label', {}, h('span', {}, 'Username'), nu),
      h('label', {}, h('span', {}, 'Starting password (at least 10 characters)'), np),
      h('label', {}, h('span', {}, 'Role'), nr),
      h('label', {}, h('span', {}, 'Client (for customer logins)'), nc)),
    h('div', { class: 'settings-foot' }, err, h('button', { type: 'button', onclick: async () => {
      err.textContent = '';
      try {
        await api('POST', '/api/users', { username: nu.value.trim(), password: np.value, role: nr.value,
          contactId: nr.value === 'customer' ? Number(nc.value) || null : null });
        render();
      } catch (ex) { err.textContent = ex.message; }
    } }, 'Add person')));
}

// Downloads the encrypted data file. Restoring replaces everything, so it asks first.
function backupCard() {
  const err = h('p', { class: 'error' });
  const file = h('input', { type: 'file', accept: '.json,application/json' });
  return h('section', { class: 'card settings section' },
    h('h2', {}, 'Backup and restore'),
    h('p', { class: 'hint' }, 'The backup is your data file, encrypted. It restores on this server with the key file already here. Scanned files are not in it: copy the attachments folder next to the data file too.'),
    h('div', { class: 'toolbar' }, h('button', { type: 'button', class: 'ghost', onclick: async () => {
      err.textContent = '';
      try {
        const res = await fetch('/api/backup', { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok) throw new Error(`Backup failed (${res.status})`);
        const url = URL.createObjectURL(await res.blob());
        const a = h('a', { href: url, download: `hearthside-backup-${todayIso()}.json` });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (ex) { err.textContent = ex.message; }
    } }, 'Download backup')),
    h('h3', {}, 'Restore from a backup'),
    h('p', { class: 'hint' }, 'Replaces all current data. The current data file is kept beside it first, as a copy.'),
    file,
    h('div', { class: 'settings-foot' }, err, h('button', { type: 'button', class: 'danger', onclick: async () => {
      err.textContent = '';
      const f = file.files[0];
      if (!f) { err.textContent = 'Choose a backup file first.'; return; }
      if (!confirm('Replace all current data with this backup?')) return;
      try {
        const res = await fetch('/api/restore', { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' }, body: f });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Restore failed (${res.status})`);
        token = null; localStorage.removeItem('crmToken'); me = null;
        alert('Restored. Please sign in again.');
        location.hash = ''; render();
      } catch (ex) { err.textContent = ex.message; }
    } }, 'Restore backup')));
}

// ---------- forms ----------

function bodyFrom(coll, rec, over = {}) {
  const b = {};
  for (const f of schema[coll].fields) {
    if (f.type === 'auto') continue;
    b[f.name] = f.type === 'tasks' ? (rec[f.name] || []).map(t => t.title) : rec[f.name];
  }
  return { ...b, ...over };
}

function linesEditor(rec, refresh, services) {
  const rowsEl = h('div', {});
  function addRow(l = { description: '', qty: 1, unitCents: 0 }) {
    const row = h('div', { class: 'line-row' },
      h('input', { class: 'd', placeholder: 'Description', value: l.description || '', oninput: refresh }),
      h('input', { class: 'q', type: 'number', step: 'any', min: '0', value: l.qty ?? 1, oninput: refresh }),
      h('input', { class: 'u', type: 'number', step: '0.01', min: '0', placeholder: '0.00', value: l.unitCents ? (l.unitCents / 100).toFixed(2) : '', oninput: refresh }),
      h('button', { type: 'button', class: 'ghost', title: 'Remove line', onclick: () => { row.remove(); refresh(); } }, '✕'));
    rowsEl.append(row);
  }
  (rec.lines || []).forEach(l => addRow(l));
  if (!(rec.lines || []).length) addRow();
  // Preset services fill a new line with the service name and price.
  const presets = h('select', {}, h('option', { value: '' }, services.length ? 'Add a preset service…' : 'No services yet (see Services)'),
    services.map(sv => h('option', { value: sv.id }, `${sv.name} · ${money(sv.unitCents)}`)));
  presets.addEventListener('change', () => {
    const sv = services.find(x => x.id === Number(presets.value));
    if (sv) { addRow({ description: sv.name, qty: 1, unitCents: sv.unitCents }); refresh(); }
    presets.value = '';
  });
  const wrap = h('div', { class: 'lines' },
    h('div', { class: 'line-row hint' }, h('span', {}, 'Description'), h('span', {}, 'Qty'), h('span', {}, 'Unit price'), h('span', {})),
    rowsEl,
    h('div', { class: 'line-actions' },
      h('button', { type: 'button', class: 'ghost', onclick: () => { addRow(); refresh(); } }, 'Add line'),
      presets));
  const read = () => [...rowsEl.querySelectorAll('.line-row')].map(r => ({
    description: r.querySelector('.d').value,
    qty: Number(r.querySelector('.q').value) || 0,
    unitCents: Math.round((Number(r.querySelector('.u').value) || 0) * 100),
  })).filter(l => l.description || l.unitCents);
  return { el: wrap, read };
}

async function buildField(f, rec, ctx) {
  const v = rec ? rec[f.name] : undefined;
  let el; let read;
  switch (f.type) {
    case 'text': el = h('input', { value: v || '' }); read = () => el.value.trim(); break;
    case 'textarea': el = h('textarea', {}, v || ''); read = () => el.value.trim(); break;
    case 'date': el = h('input', { type: 'date', value: v || '' }); read = () => el.value; break;
    case 'select': {
      const cur = v ?? f.def ?? '';
      el = h('select', {}, f.options.map(o => h('option', { value: o, selected: o === cur }, o.replace('_', ' '))));
      read = () => el.value; break;
    }
    case 'ref': {
      const items = await refList(f.ref);
      el = h('select', {}, h('option', { value: '' }, '—'),
        items.map(r => h('option', { value: r.id, selected: r.id === v }, LABEL[f.ref](r))));
      read = () => (el.value ? Number(el.value) : null); break;
    }
    case 'money': el = h('input', { type: 'number', step: '0.01', min: '0', value: v ? (v / 100).toFixed(2) : '' }); read = () => Math.round((parseFloat(el.value) || 0) * 100); break;
    case 'rate': el = h('input', { type: 'number', step: '0.01', min: '0', max: '100', value: v ?? 0 }); read = () => Number(el.value) || 0; break;
    case 'auto': el = h('input', { readOnly: true, value: v || 'Assigned on save' }); read = () => undefined; break;
    case 'tasks': el = h('textarea', {}, (v || []).map(t => t.title).join('\n')); read = () => el.value.split('\n').map(s => s.trim()).filter(Boolean); break;
    case 'steps': {
      // One step per line. A step keeps its status while its title stays the same.
      el = h('textarea', {}, (v || []).map(s => s.title).join('\n'));
      read = () => el.value.split('\n').map(s => s.trim()).filter(Boolean)
        .map(title => ({ title, status: (v || []).find(s => s.title === title)?.status || 'pending' }));
      break;
    }
    case 'lines': {
      const ed = linesEditor(rec || {}, () => ctx.refresh(), await refList('services'));
      el = ed.el; read = ed.read; break;
    }
    default: throw new Error(`Unknown field ${f.type}`);
  }
  const wide = ['textarea', 'lines', 'tasks', 'steps'].includes(f.type) || f.name === 'description';
  const label = f.name.replace(/Cents$/, '').replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase()).replace('Id', '').trim();
  const node = f.type === 'lines'
    ? h('div', { class: 'wide' }, h('span', { class: 'hint' }, 'Line items'), el)
    : h('label', { class: wide ? 'wide' : '' }, h('span', {}, label), el);
  return { node, read, name: f.name, type: f.type };
}

async function openForm(coll, rec) {
  if (!schema) schema = (await api('GET', '/api/schema')).collections;
  const def = schema[coll];
  const err = h('p', { class: 'error form-error' });
  const totalsEl = h('div', { class: 'totals' });
  const fields = [];
  const ctx = { refresh: () => updateTotals() };
  const grid = h('div', { class: 'form-grid' });

  function updateTotals() {
    const lines = fields.find(x => x.type === 'lines');
    const rate = fields.find(x => x.name === 'taxRate');
    if (!lines) return;
    const ls = lines.read();
    const sub = ls.reduce((s, l) => s + Math.round(l.qty * l.unitCents), 0);
    const tax = Math.round(sub * (rate ? rate.read() : 0) / 100);
    totalsEl.replaceChildren(h('div', {}, `Subtotal ${money(sub)}`), h('div', {}, `Tax ${money(tax)}`), h('strong', {}, `Total ${money(sub + tax)}`));
  }

  for (const f of def.fields) {
    const built = await buildField(f, rec, ctx);
    fields.push(built);
    grid.append(built.node);
  }

  const save = async () => {
    err.textContent = '';
    const body = {};
    for (const f of fields) { const v = f.read(); if (v !== undefined) body[f.name] = v; }
    return body;
  };
  const submit = async (over) => {
    try {
      const body = over ? bodyFrom(coll, rec, over) : await save();
      if (rec) await api('PUT', `/api/${coll}/${rec.id}`, body);
      else await api('POST', `/api/${coll}`, body);
      $('#dlg').close(); cache[coll] = undefined; render();
    } catch (ex) { err.textContent = ex.message; }
  };

  const form = h('form', { onsubmit: e => { e.preventDefault(); submit(); }, oninput: () => updateTotals() }, grid, totalsEl);
  const extras = h('div', { class: 'section' });
  const foot = [err];

  if (rec && coll === 'projects' && rec.steps && rec.steps.length) {
    // Finishing a step marks the current one done and makes the next one current.
    const steps = rec.steps;
    const hasCurrent = steps.some(s => s.status === 'current');
    const hasNext = steps.some(s => s.status === 'pending');
    const advance = () => {
      const out = steps.map(s => ({ ...s }));
      const cur = out.findIndex(s => s.status === 'current');
      if (cur >= 0) out[cur].status = 'done';
      const next = out.findIndex(s => s.status === 'pending');
      if (next >= 0) out[next].status = 'current';
      return out;
    };
    if (hasCurrent || hasNext) foot.unshift(h('button', { type: 'button', onclick: () => submit({ steps: advance() }) }, hasCurrent ? 'Finish step' : 'Start next step'));
    extras.append(h('h2', {}, 'Steps'), h('ol', { class: 'steps-list' }, steps.map(s => h('li', { class: s.status }, s.title, ' ',
      h('span', { class: 'muted' }, s.status === 'done' ? 'done' : s.status === 'current' ? 'in progress' : '')))));
  }

  if (rec && coll === 'quotes') {
    foot.unshift(h('button', { type: 'button', class: 'ghost', onclick: async () => {
      try { await api('POST', `/api/quotes/${rec.id}/convert`); $('#dlg').close(); cache.invoices = undefined; location.hash = '#/invoices'; render(); }
      catch (ex) { err.textContent = ex.message; }
    } }, 'Convert to invoice'));
  }

  if (rec && coll === 'invoices') {
    extras.append(h('h2', {}, `Status: ${rec.state}`));
    if (rec.payments && rec.payments.length) {
      extras.append(h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Date'), h('th', {}, 'Method'), h('th', { class: 'num' }, 'Amount'))),
        h('tbody', {}, rec.payments.map(p => h('tr', {}, h('td', {}, p.date), h('td', {}, p.method || ''), h('td', { class: 'num' }, money(p.amountCents)))))));
    }
    if (rec.status === 'draft') foot.unshift(h('button', { type: 'button', class: 'ghost', onclick: () => submit({ status: 'sent' }) }, 'Mark as sent'));
    if (rec.status === 'sent' && rec.balanceCents > 0) {
      const amt = h('input', { type: 'number', step: '0.01', min: '0.01', value: (rec.balanceCents / 100).toFixed(2) });
      const dt = h('input', { type: 'date', value: todayIso() });
      const meth = h('select', {}, ['Cash', 'Check', 'Card', 'Bank transfer', 'Other'].map(m => h('option', {}, m)));
      extras.append(h('h2', {}, 'Record a payment'), h('div', { class: 'form-grid' },
        h('label', {}, h('span', {}, 'Amount'), amt), h('label', {}, h('span', {}, 'Date'), dt), h('label', {}, h('span', {}, 'Method'), meth),
        h('div', { class: 'wide' }, h('button', { type: 'button', onclick: async () => {
          try {
            await api('POST', `/api/invoices/${rec.id}/payments`, { amountCents: Math.round(parseFloat(amt.value) * 100), date: dt.value, method: meth.value });
            $('#dlg').close(); cache.invoices = undefined; render();
          } catch (ex) { err.textContent = ex.message; }
        } }, 'Save payment'))));
    }
    if (rec.status !== 'void') foot.unshift(h('button', { type: 'button', class: 'danger', onclick: () => { if (confirm('Void this invoice? It stays in the books, marked void.')) submit({ status: 'void' }); } }, 'Void'));
  }

  if (rec && (coll === 'quotes' || coll === 'invoices')) {
    foot.unshift(h('button', { type: 'button', class: 'ghost', onclick: () => downloadPdf(coll, rec).catch(e => alert(e.message)) }, 'Download PDF'));
  }
  if (rec && coll === 'quotes' && !rec.signedAt) {
    foot.unshift(h('button', { type: 'button', class: 'ghost', onclick: () => downloadPdf(coll, rec, '?contract=1').catch(e => alert(e.message)) }, 'Download contract'));
    if (rec.status !== 'declined') foot.unshift(h('button', { type: 'button', onclick: () => signDialog(rec) }, 'Sign as contract'));
  }
  if (rec && (coll === 'quotes' || coll === 'invoices') && rec.status !== 'draft') {
    foot.unshift(h('button', { type: 'button', class: 'ghost', onclick: async () => {
      try {
        const out = await api('POST', `/api/${coll}/${rec.id}/link`);
        window.prompt('Quick view link. Anyone with it can open this document:', location.origin + out.url);
      } catch (ex) { err.textContent = ex.message; }
    } }, 'Quick view link'));
  }
  if (rec && coll === 'quotes' && rec.signedAt) {
    extras.append(h('p', { class: 'ok' }, `Signed by ${rec.signedName} on ${rec.signedAt.slice(0, 10)}. The signed copy is in Scans.`));
  }
  if (rec && (coll === 'quotes' || (coll === 'invoices' && rec.status !== 'void'))) {
    foot.unshift(h('button', { type: 'button', class: 'ghost', onclick: async () => {
      const c = (cache.contacts || []).find(x => x.id === rec.contactId);
      const to = window.prompt('Send to this email address:', (c && c.email) || '');
      if (!to) return;
      try {
        const out = await api('POST', `/api/${coll}/${rec.id}/email`, { to });
        cache[coll] = undefined;
        $('#dlg').close(); render();
        alert(`Sent to ${out.to}.`);
      } catch (ex) { err.textContent = ex.message; }
    } }, 'Email to customer'));
  }

  // Issued invoices are kept for the books, so only drafts can be deleted.
  if (rec && !(coll === 'invoices' && rec.status !== 'draft')) {
    foot.unshift(h('button', { type: 'button', class: 'danger', onclick: async () => {
      if (!confirm('Delete this record? This cannot be undone.')) return;
      try { await api('DELETE', `/api/${coll}/${rec.id}`); $('#dlg').close(); cache[coll] = undefined; render(); }
      catch (ex) { err.textContent = ex.message; }
    } }, 'Delete'));
  }
  foot.push(h('button', { type: 'button', class: 'ghost', onclick: () => $('#dlg').close() }, 'Cancel'));
  foot.push(h('button', { type: 'button', onclick: () => form.requestSubmit() }, 'Save'));

  const title = rec ? `${def.label.replace(/s$/, '')} ${LABEL[coll] ? LABEL[coll](rec) : rec.id}` : `New ${def.label.toLowerCase().replace(/s$/, '')}`;
  // A signed contract is locked: it can be read and downloaded, not changed.
  if (rec && rec.signedAt) {
    form.querySelectorAll('input, select, textarea').forEach(el => { el.disabled = true; });
    openModal(title, [form, extras], foot.filter(x => !(x.tagName === 'BUTTON' && ['Save', 'Delete'].includes(x.textContent))));
  } else {
    openModal(title, [form, extras], foot);
  }
  updateTotals();
}

// A drawn signature, kept as a white PNG so it prints the same in either theme.
function signaturePad() {
  const W = 520, H = 180, INK = '#1B1D2A';
  const canvas = h('canvas', { width: W, height: H, class: 'sig', role: 'img', 'aria-label': 'Signature pad' });
  const ctx = canvas.getContext('2d');
  let down = false, drawn = false, last = null;
  const reset = () => {
    ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = INK; ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    drawn = false;
  };
  reset();
  const at = e => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * W / r.width, y: (e.clientY - r.top) * H / r.height }; };
  canvas.addEventListener('pointerdown', e => { down = true; last = at(e); canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', e => {
    if (!down) return;
    const p = at(e);
    ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
    last = p; drawn = true;
  });
  const up = () => { down = false; };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', up);
  return { el: canvas, drawn: () => drawn, clear: reset, png: () => canvas.toDataURL('image/png') };
}

function signDialog(rec, path = `/api/quotes/${rec.id}/sign`, done = () => { cache.quotes = undefined; render(); }) {
  const pad = signaturePad();
  const c = (cache.contacts || []).find(x => x.id === rec.contactId);
  const name = h('input', { value: c ? c.name : '', placeholder: 'Full name', maxLength: 120 });
  const err = h('p', { class: 'error' });
  openModal(`Sign ${rec.number}`,
    h('div', {},
      h('p', { class: 'muted' }, 'The person signing types their name and draws their signature. Signing accepts the quote and keeps a signed PDF in Scans.'),
      h('label', {}, h('span', {}, 'Name of the person signing'), name),
      h('div', { class: 'hint section' }, 'Signature'),
      pad.el,
      h('div', { class: 'line-actions' }, h('button', { type: 'button', class: 'ghost', onclick: () => pad.clear() }, 'Clear')),
      err),
    [
      h('button', { type: 'button', class: 'ghost', onclick: () => $('#dlg').close() }, 'Cancel'),
      h('button', { type: 'button', onclick: async () => {
        err.textContent = '';
        if (!pad.drawn()) { err.textContent = 'Draw the signature first.'; return; }
        try {
          await api('POST', path, { name: name.value.trim(), signature: pad.png() });
          $('#dlg').close(); done();
        } catch (ex) { err.textContent = ex.message; }
      } }, 'Sign and accept'),
    ]);
}

// ---------- shell ----------

function renderNav(active) {
  const visible = me && me.role === 'customer' ? [['portal', 'My account']]
    : SECTIONS.filter(([k]) => !me || me.role !== 'field' || FIELD_SECTIONS.includes(k));
  $('#nav').replaceChildren(...visible.map(([key, label]) => h('button', {
    type: 'button', class: `nav-item${key === active ? ' active' : ''}`, onclick: () => { location.hash = `#/${key}`; },
  }, svgIcon(key), label)));
  const sb = $('#nav-settings');
  sb.className = `nav-item${active === 'settings' ? ' active' : ''}`;
  sb.replaceChildren(svgIcon('settings'), 'Settings');
  sb.onclick = () => { location.hash = '#/settings'; };
  sb.hidden = !!me && me.role === 'customer';
}

async function render() {
  if (!token) {
    $('#shell').hidden = true;
    try { await renderAuth(await api('GET', '/api/status')); }
    catch (e) { $('#auth').replaceChildren(h('p', { class: 'error' }, e.message)); $('#auth').hidden = false; }
    return;
  }
  $('#auth').hidden = true;
  $('#shell').hidden = false;
  if (!me) { try { me = await api('GET', '/api/me'); } catch (e) { $('#main').replaceChildren(h('p', { class: 'error' }, e.message)); return; } }
  let section = (location.hash.replace(/^#\//, '') || 'dashboard').split('/')[0];
  if (me.role === 'customer' && section === 'dashboard') section = 'portal';
  renderNav(section);
  const found = SECTIONS.find(([k]) => k === section);
  $('#page-title').textContent = section === 'settings' ? 'Settings' : section === 'portal' ? 'My account' : found ? found[1] : 'Not found';
  const main = $('#main');
  main.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
  try {
    if (!schema && me.role !== 'customer') schema = (await api('GET', '/api/schema')).collections;
    if (me.role === 'field' && !FIELD_SECTIONS.includes(section) && section !== 'settings') throw new Error('Your role cannot open this page.');
    if (me.role === 'customer' && section !== 'portal') throw new Error('Your login is for the customer portal.');
    if (section === 'dashboard') await viewDashboard(main);
    else if (section === 'scans') await viewScans(main);
    else if (section === 'portal') await viewPortal(main);
    else if (section === 'reports') await viewReports(main);
    else if (section === 'jobs') await viewBoard(main);
    else if (section === 'pipeline') await viewPipeline(main);
    else if (section === 'settings') await viewSettings(main);
    else if (COLUMNS[section]) await viewList(main, section);
    else main.replaceChildren(h('p', {}, 'Page not found.'));
  } catch (e) {
    main.replaceChildren(h('p', { class: 'error' }, e.message));
  }
  if (token) api('GET', '/api/settings').then(applyBranding).catch(() => {});
}

$('#theme').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
$('#logout').addEventListener('click', async () => {
  try { await api('POST', '/api/logout'); } catch { /* already signed out */ }
  const wasCustomer = me && me.role === 'customer';
  token = null; localStorage.removeItem('crmToken'); schema = null; me = null;
  Object.keys(cache).forEach(k => delete cache[k]);
  if (wasCustomer) { location.href = 'client.html'; return; }
  location.hash = ''; render();
});
window.addEventListener('hashchange', () => { Object.keys(cache).forEach(k => delete cache[k]); render(); });

setTheme(localStorage.getItem('crmTheme') || 'dark');
render();
