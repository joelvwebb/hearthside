// Client sign-in: customers only. Staff use the main sign-in page.
const $ = s => document.querySelector(s);
const h = (tag, props = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === false || v == null) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(x => x !== false && x != null));
  return el;
};

async function post(path, body, token) {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function me(token) {
  const res = await fetch('/api/me', { headers: { Authorization: `Bearer ${token}` } });
  return res.ok ? res.json() : null;
}

async function main() {
  const st = await fetch('/api/status').then(r => r.json());
  const accent = st.accent || '#5B5BD6';
  document.documentElement.style.setProperty('--accent', accent);
  document.documentElement.style.setProperty('--accent-soft', `${accent}1F`);
  document.documentElement.dataset.theme = localStorage.getItem('crmTheme') || 'dark';
  document.title = `${st.businessName || 'Hearthside'} · Client sign-in`;

  const err = h('p', { class: 'error' });
  const user = h('input', { name: 'username', autocomplete: 'username', required: true, minLength: 3 });
  const pass = h('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true });
  const form = h('form', {
    class: 'card auth-card',
    onsubmit: async e => {
      e.preventDefault(); err.textContent = '';
      try {
        const out = await post('/api/login', { username: user.value, password: pass.value });
        const who = await me(out.token);
        if (!who || who.role !== 'customer') {
          // Staff logins belong on the main page: end this session and say so.
          await post('/api/logout', {}, out.token).catch(() => {});
          throw new Error('This is the client sign-in. Staff sign in on the main page.');
        }
        localStorage.setItem('crmToken', out.token);
        location.href = 'index.html#/portal';
      } catch (ex) { err.textContent = ex.message; }
    },
  },
    h('div', { class: 'auth-brand' }, h('img', { src: st.logo || 'logo.svg', alt: '', width: 44, height: 44 }), h('span', {}, st.businessName || 'Hearthside')),
    h('h1', {}, 'Client sign-in'),
    h('p', { class: 'muted' }, 'See your projects, quotes and invoices.'),
    h('label', {}, h('span', {}, 'Username'), user),
    h('label', {}, h('span', {}, 'Password'), pass),
    err,
    h('button', { type: 'submit' }, 'Sign in'),
    h('p', { class: 'muted' }, h('a', { href: 'index.html' }, 'Staff sign-in')));
  $('#auth').replaceChildren(h('div', { class: 'auth-wrap' }, form));
}

main().catch(ex => { document.body.textContent = `Could not load the sign-in page: ${ex.message}`; });
