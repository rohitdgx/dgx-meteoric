// DGX || Meteoric Boost: editor and admin platform
const cfg = window.DGX_CONFIG || {};
let api = null;

const S = {
  me: null, settings: {}, clients: [], rates: {}, videos: [], assignments: [], editors: [], pool: [],
  month: new Date().toISOString().slice(0, 7), filters: {}, busy: false,
};

// ---------- helpers ----------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '#');
const money = (n) => (n == null || isNaN(n) ? '—' : '₹' + Math.round(Number(n)).toLocaleString('en-IN'));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const fmtDate = (iso) => { if (!iso) return 'No date'; const d = new Date(iso.length === 10 ? iso + 'T00:00:00' : iso); return `${DAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]}`; };
const fmtDateTime = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`; };
const monthLabel = (ym) => { const [y, m] = ym.split('-'); return `${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][+m - 1]} ${y}`; };
const shiftMonth = (ym, k) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + k, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const daysUntil = (iso) => Math.round((new Date(iso + 'T00:00:00') - new Date(todayISO() + 'T00:00:00')) / 86400000);
const isAdmin = () => S.me?.role === 'admin';

const timeLeft = (due) => {
  if (!due) return null;
  const ms = new Date(due) - Date.now();
  const abs = Math.abs(ms), h = Math.floor(abs / 3600000), m = Math.floor((abs % 3600000) / 60000);
  const txt = h >= 48 ? `${Math.floor(h / 24)}d ${h % 24}h` : `${h}h ${String(m).padStart(2, '0')}m`;
  return { late: ms < 0, text: ms < 0 ? `Late by ${txt}` : `${txt} left`, urgent: ms >= 0 && ms < 4 * 3600000 };
};

const STATUS = {
  pool: ['In pool', 'st-pool'], claimed: ['Editing', 'st-claimed'], submitted: ['Draft submitted', 'st-submitted'],
  with_client: ['With client', 'st-client'], changes: ['Changes requested', 'st-changes'], approved: ['Approved', 'st-approved'],
  posted: ['Posted', 'st-posted'], hidden: ['Not in pool', 'st-hidden'],
};
const PORTAL = { scripted: 'Scripted', shot: 'Shot', qc: 'In QC', gl: 'Green light', posted: 'Posted', arch: 'Archived' };
const chip = (key) => { const [label, cls] = STATUS[key] || [key, '']; return `<span class="chip ${cls}">${esc(label)}</span>`; };

const clientById = (id) => S.clients.find((c) => c.id === id);
const clientName = (id) => clientById(id)?.name || id;
const shortClient = (id) => { const n = clientName(id); return n.length > 26 ? n.split(' and ')[0] + ' & co' : n; };
const videoById = (id) => S.videos.find((v) => v.id === id) || S.pool.find((v) => v.id === id);
const assignmentFor = (videoId) => S.assignments.find((a) => a.video_id === videoId);
const workStatus = (v) => {
  const a = assignmentFor(v.id);
  if (a) return a.status;
  if (v.portal_status === 'posted' || v.portal_status === 'arch') return 'posted';
  return v.in_pool ? 'pool' : 'hidden';
};
const vLabel = (v) => `V${v.n ?? '?'}`;
const cleanTitle = (t) => String(t || '').replace(/^V\d+\s+/, '');

const editorRate = (editorId, clientId) => { const r = (S.editorRates || []).find((x) => x.editor_id === editorId && x.client_id === clientId); return r ? Number(r.pay) : null; };
const basePay = (a) => { if (a.pay != null) return Number(a.pay); const r = a.editor_id ? editorRate(a.editor_id, videoById(a.video_id)?.client_id) : null; if (r != null) return r; return S.settings.editor_pay != null ? Number(S.settings.editor_pay) : null; };
const lateCut = (a) => { const b = basePay(a); return a.late && b != null ? b * (Number(S.settings.late_cut_pct || 0) / 100) : 0; };
const finalPay = (a) => { const b = basePay(a); return b == null ? null : b - lateCut(a); };
const monthOf = (a) => (videoById(a.video_id)?.post_date || a.claimed_at || '').slice(0, 7);
const income = (a) => S.rates[videoById(a.video_id)?.client_id] ?? 0;
const isOverdue = (a) => ['claimed', 'changes'].includes(a.status) && a.due_at && new Date(a.due_at) < Date.now();

function toast(msg, kind = 'ok') {
  document.querySelectorAll('.toast').forEach((x) => x.remove());
  const t = document.createElement('div');
  t.className = `toast ${kind}`; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.classList.add('show'), 10);
  setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); }, 3200);
}

function modal(html, onMount) {
  closeModal();
  const wrap = document.createElement('div');
  wrap.className = 'modal-wrap'; wrap.id = 'modal';
  wrap.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
  wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) closeModal(); });
  document.body.appendChild(wrap);
  onMount?.(wrap);
  wrap.querySelector('input, textarea, select, button')?.focus();
}
const closeModal = () => $('#modal')?.remove();

function drawer(html) {
  closeDrawer();
  const wrap = document.createElement('div');
  wrap.className = 'drawer-wrap'; wrap.id = 'drawer';
  wrap.innerHTML = `<aside class="drawer">${html}</aside>`;
  wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) closeDrawer(); });
  document.body.appendChild(wrap);
  requestAnimationFrame(() => wrap.classList.add('open'));
}
const closeDrawer = () => $('#drawer')?.remove();

async function act(fn, okMsg) {
  if (S.busy) return;
  S.busy = true; document.body.classList.add('busy');
  try { const r = await fn(); if (okMsg) toast(okMsg); return r; }
  catch (e) { toast(e.message || 'Something went wrong', 'err'); throw e; }
  finally { S.busy = false; document.body.classList.remove('busy'); }
}

// ---------- data ----------
// Admins can add a script or raw files when the portal has none. Those sit in their own columns,
// so a portal sync never wipes them; here they are merged into what everyone sees.
function withExtras(v) {
  const extra = Array.isArray(v.extra_raw_links) ? v.extra_raw_links : [];
  return { ...v, portal_script: v.script, portal_raw_links: v.raw_links || [], raw_links: [...(v.raw_links || []), ...extra], script: v.script_override || v.script };
}
async function loadAll() {
  S.me = await api.me();
  if (!S.me) return;
  const [settings, clients, videos, assignments, pool] = await Promise.all([api.settings(), api.clients(), api.videos(), api.assignments(), api.pool()]);
  Object.assign(S, { settings, clients, videos: videos.map(withExtras), assignments, pool: pool.map(withExtras) });
  if (isAdmin()) {
    const [rates, editors, paid, editorRates] = await Promise.all([api.rates(), api.editors(), api.paidImports ? api.paidImports() : [], api.editorRates ? api.editorRates() : []]);
    S.rates = rates; S.editors = editors; S.editorRates = editorRates;
    // Sheet videos the client already paid for, waiting for their editor's login to exist.
    S.paidKeys = new Set((paid || []).map((p) => `${p.client_id}#${p.n}`));
  }
}
async function refresh() { await loadAll(); render(); const id = $('#drawer')?.dataset?.video; if (id) openVideo(id); }

// ---------- layout ----------
const LOGO = `<svg viewBox="0 0 100 100" class="logo" aria-hidden="true"><circle cx="50" cy="50" r="48" fill="#FFC700"/><path d="M25 57 L50 42.5 L75 57 L66.5 61.5 L58 56.5 L50 61.5 L42 56.5 L33.5 61.5 Z" fill="#0B0E13"/></svg>`;

function navItems() {
  const review = S.assignments.filter((a) => a.status === 'submitted').length;
  if (isAdmin()) {
    const myOpen = S.assignments.filter((a) => a.editor_id === S.me.id && ['claimed', 'changes'].includes(a.status)).length;
    const hasWork = S.assignments.some((a) => a.editor_id === S.me.id);
    return [
      ['dashboard', 'Dashboard'], ['review', 'Review', review], ['videos', 'All videos'],
      ...(hasWork ? [['my', 'My videos', myOpen]] : []),
      ['clients', 'Clients'], ['editors', 'Editors'], ['invoices', 'Invoices'], ['settings', 'Settings'],
    ];
  }
  const mine = S.assignments.filter((a) => ['claimed', 'changes'].includes(a.status)).length;
  return [['pool', 'Topic pool', S.pool.length], ['my', 'My videos', mine], ['invoice', 'My invoice']];
}

function route() {
  const h = location.hash.replace(/^#\/?/, '');
  const [page, arg] = h.split('/');
  return { page: page || (isAdmin() ? 'dashboard' : 'pool'), arg: decodeURIComponent(arg || '') };
}

function render() {
  const app = $('#app');
  if (!S.me) { app.innerHTML = loginView(); return; }
  const { page, arg } = route();
  const views = isAdmin()
    ? { dashboard: dashboardView, review: reviewView, pool: poolView, videos: videosView, clients: clientsView, client: () => clientView(arg),
        editors: editorsView, editor: () => editorView(arg), invoices: invoicesView, settings: settingsView, my: myView }
    : { pool: poolView, my: myView, invoice: () => invoiceView(S.me.id, true) };
  const view = views[page] || views[isAdmin() ? 'dashboard' : 'pool'];
  const current = page === 'client' ? 'clients' : page === 'editor' ? 'editors' : page;
  app.innerHTML = `
    ${api.mode === 'demo' ? `<div class="demo-bar">Preview mode with sample data from the portal. Nothing is saved to a database yet. Log in as <b>rohit</b> (admin) or <b>akash</b> (editor), password <b>demo</b>.</div>` : ''}
    <div class="shell">
      <aside class="side">
        <a class="brand" href="#/">${LOGO}<span>DGX <i>||</i> Meteoric Boost</span></a>
        <nav>${navItems().map(([k, label, n]) => `<a href="#/${k}" class="${current === k ? 'on' : ''}">${esc(label)}${n ? `<b class="count">${n}</b>` : ''}</a>`).join('')}</nav>
        <div class="me">
          <div class="avatar">${esc(S.me.display_name[0] || '?')}</div>
          <div><div class="me-name">${esc(S.me.display_name)}</div><div class="me-role">${isAdmin() ? 'Admin' : 'Editor'} · ${esc(S.me.username)}</div></div>
          <button class="btn small ghost" data-action="logout">Log out</button>
        </div>
      </aside>
      <main class="main">${view()}</main>
    </div>`;
}

function loginView() {
  let lastId = '';
  try { lastId = new URLSearchParams(location.search).get('id') || localStorage.getItem('dgx-last-id') || ''; } catch (e) {}
  lastId = lastId.toLowerCase().replace(/[^a-z0-9._-]/g, '');
  return `
  ${api.mode === 'demo' ? `<div class="demo-bar">Preview mode. Log in as <b>rohit</b> (admin) or <b>akash</b> (editor) with password <b>demo</b>.</div>` : ''}
  <div class="login">
    <form class="login-card" data-form="login">
      ${LOGO}
      <h1>DGX <i>||</i> Meteoric Boost</h1>
      <p class="muted">Log in with the ID and password your admin gave you.</p>
      <label>ID<input name="username" autocomplete="username" required autocapitalize="none" spellcheck="false" placeholder="e.g. akash" value="${lastId}"></label>
      <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
      <button class="btn primary wide" type="submit">Log in</button>
      <p class="err" id="login-err"></p>
    </form>
  </div>`;
}

const header = (title, sub = '', right = '') => `<header class="page-head"><div><h1>${title}</h1>${sub ? `<p class="muted">${sub}</p>` : ''}</div><div class="head-right">${right}</div></header>`;
const monthPicker = () => `<div class="month-pick"><button class="icon-btn" data-action="month" data-k="-1" aria-label="Previous month">‹</button><span>${monthLabel(S.month)}</span><button class="icon-btn" data-action="month" data-k="1" aria-label="Next month">›</button></div>`;
const empty = (msg) => `<div class="empty">${esc(msg)}</div>`;

// ---------- topic pool ----------
function poolCard(v) {
  const dLeft = v.post_date ? daysUntil(v.post_date) : null;
  const when = v.post_date ? `${fmtDate(v.post_date)}${dLeft != null && dLeft >= 0 && dLeft <= 14 ? ` · ${dLeft === 0 ? 'today' : dLeft === 1 ? 'tomorrow' : `in ${dLeft} days`}` : dLeft < 0 ? ' · date passed' : ''}` : 'No posting date';
  const raws = (v.raw_links || []).length;
  return `
  <article class="card pool-card">
    <div class="card-top"><span class="client-tag">${esc(shortClient(v.client_id))}</span><span class="vnum">${vLabel(v)}</span></div>
    <h3>${esc(cleanTitle(v.title))}</h3>
    ${v.topic_on_top ? `<p class="tot">“${esc(v.topic_on_top)}”</p>` : ''}
    <div class="meta"><span>📅 ${esc(when)}</span><span>🎬 ${esc(v.format || 'Format not set')}</span></div>
    <div class="meta"><span class="${raws ? '' : 'warn'}">${raws ? `📁 ${raws} raw file${raws > 1 ? 's' : ''}` : '📁 Raw files not uploaded yet'}</span><span>${v.script ? '📝 Script ready' : '📝 No script yet'}</span></div>
    <div class="card-actions">
      <button class="btn ghost" data-action="open-video" data-id="${esc(v.id)}">View details</button>
      ${isAdmin() ? `<button class="btn" data-action="assign-open" data-id="${esc(v.id)}">Assign</button>` : raws ? `<button class="btn primary" data-action="claim" data-id="${esc(v.id)}">Claim</button>` : `<button class="btn" disabled title="You can claim it once the footage is uploaded">Waiting for footage</button>`}
    </div>
  </article>`;
}

function poolView() {
  const f = S.filters.pool || {};
  let list = S.pool;
  if (f.client) list = list.filter((v) => v.client_id === f.client);
  if (f.q) { const q = f.q.toLowerCase(); list = list.filter((v) => (v.title + ' ' + (v.topic_on_top || '')).toLowerCase().includes(q)); }
  if (f.raw) list = list.filter((v) => (v.raw_links || []).length);
  // Ready-to-edit videos first, then by posting date
  list = list.slice().sort((a, b) => (!!(b.raw_links || []).length - !!(a.raw_links || []).length) || (a.post_date || '9').localeCompare(b.post_date || '9'));
  const pay = S.settings.editor_pay;
  const rules = `Claim any video. The first draft is due within <b>${S.settings.claim_hours || 24} hours</b>, or your pay for that video drops <b>${S.settings.late_cut_pct || 10}%</b>. Once claimed, you can't hand it back. Ask Rohit or Jashan personally for the editor brief and references.`;
  return `
    ${header('Topic pool', isAdmin() ? `${S.pool.length} videos waiting for an editor.` : rules,
      !isAdmin() ? `<div class="pay-pill">Your pay: <b>${pay != null ? money(pay) + ' per video' : 'set by admin soon'}</b></div>` : '')}
    <div class="filters" data-scope="pool">
      <select data-filter="client"><option value="">All clients</option>${S.clients.filter((c) => !c.archived).map((c) => `<option value="${esc(c.id)}" ${f.client === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <input data-filter="q" type="search" placeholder="Search topics" value="${esc(f.q || '')}">
      <label class="check"><input type="checkbox" data-filter="raw" ${f.raw ? 'checked' : ''}> Raw files ready</label>
    </div>
    ${list.length ? `<div class="grid">${list.map(poolCard).join('')}</div>` : empty(S.pool.length ? 'No videos match these filters.' : 'The pool is empty right now. New videos appear here after the portal sync.')}`;
}

// ---------- editor: my videos ----------
function workCard(a) {
  const v = videoById(a.video_id) || { title: 'Video removed', client_id: '', raw_links: [] };
  const tl = ['claimed', 'changes'].includes(a.status) ? timeLeft(a.due_at) : null;
  const needsWork = ['claimed', 'changes'].includes(a.status) && a.editor_id === S.me.id;
  return `
  <article class="card work-card ${tl?.late ? 'is-late' : ''}">
    <div class="card-top"><span class="client-tag">${esc(shortClient(v.client_id))}</span>${chip(a.status)}</div>
    <h3><a href="#" data-action="open-video" data-id="${esc(a.video_id)}">${vLabel(v)} · ${esc(cleanTitle(v.title))}</a></h3>
    <div class="meta"><span>📅 Posts ${esc(fmtDate(v.post_date))}</span>${tl ? `<span class="timer ${tl.late ? 'late' : tl.urgent ? 'urgent' : ''}" data-due="${esc(a.due_at)}">⏱ ${esc(tl.text)}</span>` : ''}${a.late ? `<span class="warn">First draft was late (−${S.settings.late_cut_pct || 10}%)</span>` : ''}</div>
    ${a.status === 'changes' && a.latest_notes ? `<div class="notes"><b>Changes from client</b><p>${esc(a.latest_notes)}</p></div>` : ''}
    ${a.status === 'with_client' ? `<div class="notes calm">Your draft is with the client. You'll see any changes here.</div>` : ''}
    ${needsWork ? `
      <form class="submit-row" data-form="submit" data-id="${esc(a.id)}">
        <input name="link" type="url" required placeholder="Paste your Frame.io link (frame.io or f.io)">
        <input name="note" placeholder="Note for the team (optional)">
        <button class="btn primary" type="submit">${a.status === 'changes' ? 'Submit changes' : 'Submit draft'}</button>
      </form>` : a.latest_link ? `<div class="meta"><a class="link" href="${esc(safeUrl(a.latest_link))}" target="_blank" rel="noopener">▶ Latest draft on Frame.io</a></div>` : ''}
  </article>`;
}

function myView() {
  const mine = S.assignments.filter((a) => a.editor_id === S.me.id);
  const todo = mine.filter((a) => ['claimed', 'changes'].includes(a.status)).sort((a, b) => new Date(a.due_at || 8e15) - new Date(b.due_at || 8e15));
  const waiting = mine.filter((a) => ['submitted', 'with_client'].includes(a.status));
  const done = mine.filter((a) => a.status === 'approved');
  return `
    ${header('My videos', 'Everything you have claimed. Submit your Frame.io link here and it goes straight to the team.')}
    <section><h2 class="sec">To do <span>${todo.length}</span></h2>${todo.length ? `<div class="grid">${todo.map(workCard).join('')}</div>` : empty('Nothing to edit. Pick a video from the topic pool.')}</section>
    <section><h2 class="sec">With the team or client <span>${waiting.length}</span></h2>${waiting.length ? `<div class="grid">${waiting.map(workCard).join('')}</div>` : empty('No drafts waiting.')}</section>
    <section><h2 class="sec">Approved <span>${done.length}</span></h2>${done.length ? `<div class="grid">${done.map(workCard).join('')}</div>` : empty('No approved videos yet.')}</section>`;
}

// ---------- invoice ----------
function invoiceLines(editorId, month) {
  return S.assignments.filter((a) => a.editor_id === editorId && monthOf(a) === month)
    .map((a) => ({ a, v: videoById(a.video_id) || { title: 'Video removed', client_id: '' } }))
    .sort((x, y) => (x.v.post_date || '').localeCompare(y.v.post_date || ''));
}

function invoiceView(editorId, editorSelf = false) {
  const ed = editorSelf ? S.me : S.editors.find((e) => e.id === editorId);
  if (!ed) return empty('Pick an editor.');
  const all = invoiceLines(editorId, S.month);
  // Videos already paid are left off the bill; only their total is shown.
  const paidLines = all.filter(({ a }) => a.editor_paid);
  const lines = all.filter(({ a }) => !a.editor_paid);
  const payUnset = S.settings.editor_pay == null && lines.some(({ a }) => a.pay == null);
  const total = lines.reduce((s, { a }) => s + (finalPay(a) || 0), 0);
  const paid = paidLines.reduce((s, { a }) => s + (finalPay(a) || 0), 0);
  const cuts = lines.reduce((s, { a }) => s + lateCut(a), 0);
  return `
    ${editorSelf ? header('My invoice', 'Every video you claim is added here automatically, under its posting month.', monthPicker() + `<button class="btn" data-action="print">Print / Save PDF</button>`) : ''}
    <div class="invoice">
      <div class="inv-head">
        <div class="inv-brand">${LOGO}<div><b>DGX || Meteoric Boost</b><span>Editor invoice</span></div></div>
        <div class="inv-meta"><div><span>Editor</span><b>${esc(ed.display_name)}</b></div><div><span>Month</span><b>${monthLabel(S.month)}</b></div><div><span>Videos due</span><b>${lines.length}</b></div></div>
      </div>
      <div class="inv-summary">
        <div><span>Already paid</span><b>${money(paid)}</b><small>${paidLines.length} video${paidLines.length === 1 ? '' : 's'}</small></div>
        <div class="due"><span>Remaining to pay</span><b>${money(total)}</b><small>${lines.length} video${lines.length === 1 ? '' : 's'}</small></div>
      </div>
      ${paidLines.length ? `<details class="paid-list"><summary>See the ${paidLines.length} paid video${paidLines.length === 1 ? '' : 's'}</summary><ul>${paidLines.map(({ a, v }) => `<li>${esc(fmtDate(v.post_date))} · ${esc(shortClient(v.client_id))} · ${vLabel(v)} ${esc(cleanTitle(v.title))} <b>${money(finalPay(a))}</b>${isAdmin() ? ` <label class="check inline"><input type="checkbox" data-action="flag" data-field="editor_paid" data-id="${esc(a.id)}" checked> Paid</label>` : ''}</li>`).join('')}</ul></details>` : ''}
      ${payUnset ? `<div class="notes calm">Editor pay per video hasn't been set yet, so amounts show as “—”. They'll fill in automatically once an admin sets it.</div>` : ''}
      ${lines.length ? `
      <table class="table inv-table">
        <thead><tr><th>#</th><th>Posting</th><th>Client</th><th>Video</th><th>Status</th><th class="r">Pay</th><th class="r">Late cut</th><th class="r">Amount</th><th>Paid</th></tr></thead>
        <tbody>${lines.map(({ a, v }, i) => `
          <tr><td>${i + 1}</td><td>${esc(fmtDate(v.post_date))}</td><td>${esc(shortClient(v.client_id))}</td><td>${vLabel(v)} ${esc(cleanTitle(v.title))}</td><td>${chip(a.status)}</td>
          <td class="r">${money(basePay(a))}</td><td class="r ${a.late ? 'neg' : ''}">${a.late ? '−' + money(lateCut(a)) : '—'}</td><td class="r"><b>${money(finalPay(a))}</b></td>
          <td>${isAdmin() ? `<label class="check"><input type="checkbox" data-action="flag" data-field="editor_paid" data-id="${esc(a.id)}" ${a.editor_paid ? 'checked' : ''}> ${a.editor_paid ? 'Paid' : 'Due'}</label>` : a.editor_paid ? '<span class="chip st-approved">Paid</span>' : '<span class="chip st-hidden">Due</span>'}</td></tr>`).join('')}
        </tbody>
      </table>
      <div class="inv-total">
        ${cuts ? `<div><span>Late cuts</span><b class="neg">−${money(cuts)}</b></div>` : ''}
        <div><span>Already paid (not on this bill)</span><b>${money(paid)}</b></div>
        <div class="grand"><span>REMAINING</span><b>${money(total)}</b></div>
      </div>` : empty(paidLines.length ? 'Everything for this month is paid.' : 'No videos claimed for this month.')}
      <p class="inv-foot">The first draft is due ${S.settings.claim_hours || 24} hours after claiming. A late first draft takes a ${S.settings.late_cut_pct || 10}% cut on that video.</p>
    </div>`;
}

// ---------- admin: dashboard ----------
function stats(list) {
  const inc = list.reduce((s, a) => s + income(a), 0);
  const cost = list.reduce((s, a) => s + (finalPay(a) || 0), 0);
  return { n: list.length, inc, cost, profit: inc - cost };
}

function leaderboard(month) {
  const rows = S.editors.filter((e) => e.role === 'editor' || S.assignments.some((a) => a.editor_id === e.id)).map((e) => {
    const mine = S.assignments.filter((a) => a.editor_id === e.id && (!month || monthOf(a) === month));
    const firsts = mine.filter((a) => a.first_submitted_at && a.due_at);
    const ontime = firsts.filter((a) => !a.late).length;
    return { e, delivered: mine.filter((a) => a.status === 'approved').length, active: mine.filter((a) => ['claimed', 'changes'].includes(a.status)).length,
      total: mine.length, onTimePct: firsts.length ? Math.round((ontime / firsts.length) * 100) : null, earn: mine.reduce((s, a) => s + (finalPay(a) || 0), 0) };
  });
  return rows.sort((a, b) => b.delivered - a.delivered || (b.onTimePct ?? -1) - (a.onTimePct ?? -1) || b.total - a.total);
}

function dashboardView() {
  // Income counts only what the client still has to pay: videos already paid for are left out.
  const paidKeys = S.paidKeys || new Set();
  const isPaidVideo = (v) => !!v && paidKeys.has(`${v.client_id}#${v.n}`);
  const claimedInMonth = S.assignments.filter((a) => monthOf(a) === S.month && !a.client_paid && !isPaidVideo(videoById(a.video_id)));
  // Videos the client has handed over (raw files uploaded) that nobody has claimed yet still count as income.
  // Their editor cost is estimated at the current editor pay.
  const readyPool = S.pool
    .filter((v) => (v.raw_links || []).length && (v.post_date || '').slice(0, 7) === S.month && videoById(v.id) && !isPaidVideo(videoById(v.id)))
    .map((v) => ({ video_id: v.id, pay: null, late: false, status: 'pool' }));
  const inMonth = [...claimedInMonth, ...readyPool];
  const st = stats(inMonth);
  const delivered = stats(inMonth.filter((a) => a.status === 'approved'));
  const review = S.assignments.filter((a) => a.status === 'submitted');
  const overdue = S.assignments.filter(isOverdue);
  const today = todayISO();
  const upcoming = S.videos.filter((v) => v.post_date && v.post_date >= today && daysUntil(v.post_date) <= 7 && v.portal_status !== 'arch')
    .sort((a, b) => a.post_date.localeCompare(b.post_date));
  const unpriced = S.clients.filter((c) => !c.archived && S.rates[c.id] == null);
  const lb = leaderboard(S.month).slice(0, 6);
  const perClient = S.clients.filter((c) => !c.archived).map((c) => ({ c, ...stats(inMonth.filter((a) => videoById(a.video_id)?.client_id === c.id)) })).filter((r) => r.n);
  return `
    ${header('Dashboard', `Hi ${esc(S.me.display_name)}. Here's ${monthLabel(S.month)} at a glance.`, monthPicker())}
    <div class="kpis">
      <div class="kpi"><span>Client income</span><b>${money(st.inc)}</b><small>${claimedInMonth.length} with editors + ${readyPool.length} ready for first draft</small></div>
      <div class="kpi"><span>Editor cost</span><b>${S.settings.editor_pay == null ? '—' : money(st.cost)}</b><small>${S.settings.editor_pay == null ? 'Set editor pay in Settings' : 'after late cuts'}</small></div>
      <div class="kpi hl"><span>Profit</span><b>${S.settings.editor_pay == null ? '—' : money(st.profit)}</b><small>${S.settings.editor_pay == null ? 'Needs editor pay' : `${money(delivered.profit)} from approved videos`}</small></div>
      <div class="kpi"><span>In the pool</span><b>${S.pool.length}</b><small>waiting for an editor</small></div>
    </div>
    ${unpriced.length ? `<div class="notes">No budget set for ${unpriced.map((c) => esc(c.name)).join(', ')}. Their videos count as ₹0 until you add one in <a href="#/settings">Settings</a>.</div>` : ''}
    <div class="two-col">
      <section class="panel">
        <h2 class="sec">Needs you</h2>
        <a class="todo" href="#/review"><b>${review.length}</b> draft${review.length === 1 ? '' : 's'} to review</a>
        <a class="todo ${overdue.length ? 'bad' : ''}" href="#/videos" data-action="filter-overdue"><b>${overdue.length}</b> overdue</a>
        <a class="todo" href="#/review"><b>${S.assignments.filter((a) => a.status === 'with_client').length}</b> with clients</a>
      </section>
      <section class="panel">
        <h2 class="sec">Leaderboard <span>${monthLabel(S.month)}</span></h2>
        ${lb.length ? `<ol class="lb">${lb.map((r, i) => `<li><span class="rank r${i + 1}">${i + 1}</span><a href="#/editor/${esc(r.e.id)}">${esc(r.e.display_name)}</a><span class="muted">${r.delivered} delivered</span><span class="muted">${r.onTimePct == null ? '—' : r.onTimePct + '% on time'}</span></li>`).join('')}</ol>` : empty('No editors yet.')}
      </section>
    </div>
    <section class="panel">
      <h2 class="sec">Upcoming postings <span>next 7 days</span></h2>
      ${upcoming.length ? `<table class="table"><thead><tr><th>Date</th><th>Client</th><th>Video</th><th>Editor</th><th>Status</th></tr></thead><tbody>
        ${upcoming.map((v) => { const a = assignmentFor(v.id); return `<tr class="click" data-action="open-video" data-id="${esc(v.id)}"><td>${esc(fmtDate(v.post_date))}</td><td>${esc(shortClient(v.client_id))}</td><td>${vLabel(v)} ${esc(cleanTitle(v.title))}</td><td class="nowrap">${a ? esc(a.editor_name) : '<span class="muted">Nobody yet</span>'}</td><td>${chip(workStatus(v))}</td></tr>`; }).join('')}
      </tbody></table>` : empty('Nothing posting in the next 7 days.')}
    </section>
    <section class="panel">
      <h2 class="sec">By client <span>${monthLabel(S.month)}</span></h2>
      ${perClient.length ? `<table class="table"><thead><tr><th>Client</th><th class="r">Videos</th><th class="r">Rate</th><th class="r">Income</th><th class="r">Editor cost</th><th class="r">Profit</th></tr></thead><tbody>
        ${perClient.map((r) => `<tr class="click" data-href="#/client/${esc(r.c.id)}"><td>${esc(r.c.name)}</td><td class="r">${r.n}</td><td class="r">${money(S.rates[r.c.id])}</td><td class="r">${money(r.inc)}</td><td class="r">${S.settings.editor_pay == null ? '—' : money(r.cost)}</td><td class="r"><b>${S.settings.editor_pay == null ? '—' : money(r.profit)}</b></td></tr>`).join('')}
        <tr class="total"><td>TOTAL</td><td class="r">${st.n}</td><td></td><td class="r">${money(st.inc)}</td><td class="r">${S.settings.editor_pay == null ? '—' : money(st.cost)}</td><td class="r">${S.settings.editor_pay == null ? '—' : money(st.profit)}</td></tr>
      </tbody></table>` : empty('No videos in work this month.')}
    </section>`;
}

// ---------- admin: review ----------
function reviewCard(a) {
  const v = videoById(a.video_id) || { title: 'Video removed', client_id: '' };
  return `
  <article class="card review-card">
    <div class="card-top"><span class="client-tag">${esc(shortClient(v.client_id))}</span>${chip(a.status)}</div>
    <h3><a href="#" data-action="open-video" data-id="${esc(a.video_id)}">${vLabel(v)} · ${esc(cleanTitle(v.title))}</a></h3>
    <div class="meta"><span>✂️ ${esc(a.editor_name)}</span><span>📅 Posts ${esc(fmtDate(v.post_date))}</span><span>Round ${a.rounds || 1}</span>${a.late ? `<span class="warn">Late first draft</span>` : ''}</div>
    ${a.latest_link ? `<a class="btn ghost wide" href="${esc(safeUrl(a.latest_link))}" target="_blank" rel="noopener">▶ Open draft on Frame.io</a>` : ''}
    <div class="card-actions">
      ${a.status === 'submitted' ? `<button class="btn green" data-action="review" data-do="green_light" data-id="${esc(a.id)}">Green light (sent to client)</button>` : ''}
      <button class="btn warn-btn" data-action="changes-open" data-id="${esc(a.id)}">Send changes</button>
      <button class="btn primary" data-action="review" data-do="approve" data-id="${esc(a.id)}">Approve</button>
    </div>
  </article>`;
}

function reviewView() {
  const sub = S.assignments.filter((a) => a.status === 'submitted');
  const withC = S.assignments.filter((a) => a.status === 'with_client');
  const overdue = S.assignments.filter(isOverdue);
  return `
    ${header('Review', 'Drafts from editors. Green light one once you have sent it to the client group, then approve or send the client\'s changes back.')}
    <section><h2 class="sec">To review <span>${sub.length}</span></h2>${sub.length ? `<div class="grid">${sub.map(reviewCard).join('')}</div>` : empty('No new drafts.')}</section>
    <section><h2 class="sec">With clients <span>${withC.length}</span></h2>${withC.length ? `<div class="grid">${withC.map(reviewCard).join('')}</div>` : empty('Nothing with clients right now.')}</section>
    <section><h2 class="sec">Overdue <span>${overdue.length}</span></h2>${overdue.length ? `<div class="grid">${overdue.map(workCard).join('')}</div>` : empty('Nobody is late. Nice.')}</section>`;
}

// ---------- admin: all videos ----------
function videosView() {
  const f = S.filters.videos || {};
  const tab = f.tab || 'assigned';
  let base = S.videos.filter((v) => v.portal_status !== 'arch');
  if (f.client) base = base.filter((v) => v.client_id === f.client);
  if (f.month) base = base.filter((v) => (v.post_date || '').startsWith(S.month));
  if (f.q) { const q = f.q.toLowerCase(); base = base.filter((v) => v.title.toLowerCase().includes(q)); }
  const assigned = base.filter((v) => assignmentFor(v.id));
  const unassigned = base.filter((v) => !assignmentFor(v.id) && v.portal_status !== 'posted');
  let list = tab === 'unassigned' ? unassigned : assigned;
  if (tab === 'assigned') {
    if (f.status === 'overdue') list = list.filter((v) => isOverdue(assignmentFor(v.id)));
    else if (f.status) list = list.filter((v) => workStatus(v) === f.status);
    if (f.editor) list = list.filter((v) => assignmentFor(v.id)?.editor_id === f.editor);
  } else if (f.raw === 'yes') list = list.filter((v) => (v.raw_links || []).length);
  else if (f.raw === 'no') list = list.filter((v) => !(v.raw_links || []).length);
  list = list.slice().sort((a, b) => (a.post_date || '9').localeCompare(b.post_date || '9'));
  const groups = S.clients.filter((c) => list.some((v) => v.client_id === c.id)).map((c) => ({ c, vids: list.filter((v) => v.client_id === c.id) }));
  const row = (v) => {
    const a = assignmentFor(v.id); const tl = a && ['claimed', 'changes'].includes(a.status) ? timeLeft(a.due_at) : null; const raws = (v.raw_links || []).length;
    return tab === 'assigned'
      ? `<tr class="click" data-action="open-video" data-id="${esc(v.id)}"><td class="nowrap">${esc(fmtDate(v.post_date))}</td><td>${vLabel(v)} ${esc(cleanTitle(v.title))}</td><td class="nowrap">${esc(a.editor_name)}</td><td>${chip(workStatus(v))}</td><td>${tl ? `<span class="timer ${tl.late ? 'late' : tl.urgent ? 'urgent' : ''}" data-due="${esc(a.due_at)}">${esc(tl.text)}</span>` : ''}</td></tr>`
      : `<tr class="click" data-action="open-video" data-id="${esc(v.id)}"><td class="nowrap">${esc(fmtDate(v.post_date))}</td><td>${vLabel(v)} ${esc(cleanTitle(v.title))}</td><td class="muted nowrap">${esc(PORTAL[v.portal_status] || v.portal_status || '')}</td><td class="nowrap ${raws ? '' : 'warn'}">${raws ? `📁 ${raws}` : 'No raw files'}</td><td class="nowrap">${v.script ? '📝 Ready' : '<span class="muted">No script</span>'}</td><td class="r"><button class="btn small" data-action="open-video" data-id="${esc(v.id)}">${raws ? 'Assign' : 'Add files & assign'}</button></td></tr>`;
  };
  const head = tab === 'assigned'
    ? '<tr><th>Posting</th><th>Video</th><th>Editor</th><th>Status</th><th>Due</th></tr>'
    : '<tr><th>Posting</th><th>Video</th><th>Portal</th><th>Raw files</th><th>Script</th><th></th></tr>';
  return `
    ${header('All videos', `${list.length} ${tab === 'assigned' ? 'assigned' : 'unassigned'} videos`, monthPicker())}
    <div class="seg">
      <button class="${tab === 'assigned' ? 'on' : ''}" data-action="videos-tab" data-k="assigned">Assigned <b>${assigned.length}</b></button>
      <button class="${tab === 'unassigned' ? 'on' : ''}" data-action="videos-tab" data-k="unassigned">Unassigned <b>${unassigned.length}</b></button>
    </div>
    <div class="filters" data-scope="videos">
      <select data-filter="client"><option value="">All clients</option>${S.clients.filter((c) => !c.archived).map((c) => `<option value="${esc(c.id)}" ${f.client === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      ${tab === 'assigned' ? `
      <select data-filter="status"><option value="">Any status</option>${['claimed', 'submitted', 'with_client', 'changes', 'approved', 'overdue'].map((k) => `<option value="${k}" ${f.status === k ? 'selected' : ''}>${k === 'overdue' ? 'Overdue' : STATUS[k][0]}</option>`).join('')}</select>
      <select data-filter="editor"><option value="">Any editor</option>${S.editors.filter((e) => e.role === 'editor' || S.assignments.some((a) => a.editor_id === e.id)).map((e) => `<option value="${esc(e.id)}" ${f.editor === e.id ? 'selected' : ''}>${esc(e.display_name)}</option>`).join('')}</select>` : `
      <select data-filter="raw"><option value="">Raw files: any</option><option value="yes" ${f.raw === 'yes' ? 'selected' : ''}>Raw files ready</option><option value="no" ${f.raw === 'no' ? 'selected' : ''}>No raw files</option></select>`}
      <label class="check"><input type="checkbox" data-filter="month" ${f.month ? 'checked' : ''}> Only ${monthLabel(S.month)}</label>
      <input data-filter="q" type="search" placeholder="Search" value="${esc(f.q || '')}">
    </div>
    ${groups.length > 1 ? `<div class="group-tools"><button class="btn small ghost" data-action="groups-all" data-k="open">Open all</button><button class="btn small ghost" data-action="groups-all" data-k="close">Close all</button></div>` : ''}
    ${groups.length ? groups.map(({ c, vids }) => { const open = groups.length === 1 || (S.openGroups || {})[`${tab}:${c.id}`];
      return `
      <section class="panel client-group ${open ? 'open' : ''}">
        <button class="group-head" data-action="toggle-group" data-k="${esc(`${tab}:${c.id}`)}" aria-expanded="${open ? 'true' : 'false'}">
          <span class="arrow">${open ? '▾' : '▸'}</span><b>${esc(c.name)}</b><span class="muted">${vids.length} video${vids.length === 1 ? '' : 's'}${tab === 'assigned' ? '' : ` · ${money(S.rates[c.id])} each`}${tab === 'unassigned' ? ` · ${vids.filter((v) => !(v.raw_links || []).length).length} without raw files` : ''}</span>
        </button>
        ${open ? `<div class="table-wrap"><table class="table"><thead>${head}</thead><tbody>${vids.map(row).join('')}</tbody></table></div>` : ''}
      </section>`; }).join('') : empty(tab === 'assigned' ? 'No assigned videos match. Check the Unassigned tab.' : 'No unassigned videos match.')}`;
}

// ---------- admin: clients ----------
function clientsView() {
  const today = todayISO();
  return `
    ${header('Clients', 'Pulled from the Meteoric portal. Click a client to see their posting calendar.')}
    <div class="grid">${S.clients.filter((c) => !c.archived).map((c) => {
      const vids = S.videos.filter((v) => v.client_id === c.id && v.portal_status !== 'arch');
      const next = vids.filter((v) => v.post_date >= today).sort((a, b) => a.post_date.localeCompare(b.post_date))[0];
      const active = vids.filter((v) => ['claimed', 'changes', 'submitted', 'with_client'].includes(workStatus(v))).length;
      return `<a class="card client-card" href="#/client/${esc(c.id)}">
        <div class="card-top"><span class="avatar big">${esc(c.name[0])}</span><span class="rate">${S.rates[c.id] != null ? money(S.rates[c.id]) + ' / video' : 'No budget set'}</span></div>
        <h3>${esc(c.name)}</h3><p class="muted">${esc(c.handle || '')}</p>
        <div class="meta"><span>${vids.length} videos</span><span>${active} in work</span><span>${S.pool.filter((v) => v.client_id === c.id).length} in pool</span></div>
        <div class="next">${next ? `Next post: <b>${esc(fmtDate(next.post_date))}</b> · ${vLabel(next)} ${esc(cleanTitle(next.title))}` : 'No upcoming posts'}</div>
      </a>`; }).join('')}</div>`;
}

function calendar(vids) {
  const [y, m] = S.month.split('-').map(Number);
  const first = new Date(y, m - 1, 1), daysIn = new Date(y, m, 0).getDate();
  const lead = (first.getDay() + 6) % 7; // weeks start Monday
  const cells = [];
  for (let i = 0; i < lead; i++) cells.push('<div class="cal-cell off"></div>');
  const today = todayISO();
  for (let d = 1; d <= daysIn; d++) {
    const iso = `${S.month}-${String(d).padStart(2, '0')}`;
    const items = vids.filter((v) => v.post_date === iso);
    cells.push(`<div class="cal-cell ${iso === today ? 'today' : ''}"><span class="cal-d">${d}</span>${items.map((v) => `<button class="cal-item ${STATUS[workStatus(v)]?.[1] || ''}" data-action="open-video" data-id="${esc(v.id)}" title="${esc(v.title)}">${vLabel(v)} ${esc(cleanTitle(v.title))}</button>`).join('')}</div>`);
  }
  return `<div class="cal"><div class="cal-head">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((x) => `<div>${x}</div>`).join('')}</div><div class="cal-grid">${cells.join('')}</div></div>`;
}

function clientView(id) {
  const c = clientById(id);
  if (!c) return empty('Client not found.');
  const vids = S.videos.filter((v) => v.client_id === id && v.portal_status !== 'arch');
  const cf = S.filters.clientStatus || '';
  const shown = cf ? vids.filter((v) => workStatus(v) === cf) : vids;
  const monthVids = shown.filter((v) => (v.post_date || '').startsWith(S.month));
  const st = stats(S.assignments.filter((a) => videoById(a.video_id)?.client_id === id && monthOf(a) === S.month));
  return `
    ${header(esc(c.name), esc(c.handle || ''), monthPicker())}
    <div class="kpis">
      <div class="kpi"><span>Budget per video</span><b>${money(S.rates[id])}</b><small><a href="#/settings">Change in Settings</a></small></div>
      <div class="kpi"><span>Posts this month</span><b>${vids.filter((v) => (v.post_date || '').startsWith(S.month)).length}</b><small>${vids.filter((v) => (v.post_date || '').startsWith(S.month) && !assignmentFor(v.id)).length} not assigned yet</small></div>
      <div class="kpi"><span>Income</span><b>${money(st.inc)}</b><small>${st.n} videos in work</small></div>
      <div class="kpi hl"><span>Profit</span><b>${S.settings.editor_pay == null ? '—' : money(st.profit)}</b><small>after editor pay</small></div>
    </div>
    <div class="legend">
      <button class="chip-btn ${cf ? '' : 'on'}" data-action="client-status" data-k=""><span class="chip">All</span></button>
      ${['pool', 'hidden', 'claimed', 'submitted', 'with_client', 'changes', 'approved', 'posted'].map((k) => `<button class="chip-btn ${cf === k ? 'on' : ''}" data-action="client-status" data-k="${k}">${chip(k)} <small>${vids.filter((v) => (v.post_date || '').startsWith(S.month) && workStatus(v) === k).length}</small></button>`).join('')}
    </div>
    ${calendar(shown)}
    <section class="panel"><h2 class="sec">${monthLabel(S.month)} list</h2>
      ${monthVids.length ? `<table class="table"><thead><tr><th>Posting</th><th>Video</th><th>Editor</th><th>Status</th></tr></thead><tbody>
        ${monthVids.sort((a, b) => a.post_date.localeCompare(b.post_date)).map((v) => { const a = assignmentFor(v.id); return `<tr class="click" data-action="open-video" data-id="${esc(v.id)}"><td>${esc(fmtDate(v.post_date))}</td><td>${vLabel(v)} ${esc(cleanTitle(v.title))}</td><td>${a ? esc(a.editor_name) : '<span class="muted">—</span>'}</td><td>${chip(workStatus(v))}</td></tr>`; }).join('')}
      </tbody></table>` : empty(cf ? 'No videos with this status this month.' : 'No posts this month.')}
    </section>`;
}

// ---------- admin: editors ----------
function editorsView() {
  const lb = leaderboard(null);
  const unlinked = [...new Set(S.assignments.filter((a) => !a.editor_id).map((a) => a.editor_name))];
  return `
    ${header('Editors', 'Every login and its ID. Switch off someone who leaves to keep their invoice, or remove the login completely.')}
    <form class="panel add-editor" data-form="add-editor">
      <h2 class="sec">Create a login</h2>
      <div class="row">
        <label>Type<select name="role"><option value="editor" selected>Editor</option><option value="admin">Admin</option></select></label>
        <label>Name<input name="display_name" required placeholder="e.g. Akash"></label>
        <label>Login ID<input name="username" required placeholder="e.g. akash" autocapitalize="none" spellcheck="false"></label>
        <label>Password<input name="password" required minlength="6" placeholder="at least 6 characters"></label>
        <button class="btn primary" type="submit">Create login</button>
      </div>
      ${unlinked.length ? `<p class="muted small">Waiting for a login (from the old sheets): ${unlinked.map(esc).join(', ')}. Use the same name and their videos move into their login.</p>` : ''}
    </form>
    <div class="table-wrap"><table class="table"><thead><tr><th>Editor</th><th>ID</th><th class="r">In work</th><th class="r">Approved</th><th class="r">On time</th><th class="r">All time pay</th><th></th></tr></thead><tbody>
      ${S.editors.map((e) => { const r = lb.find((x) => x.e.id === e.id);
        return `<tr class="${e.active ? '' : 'dim'}"><td><a href="#/editor/${esc(e.id)}">${esc(e.display_name)}</a> ${e.role === 'admin' ? '<span class="chip st-client">Admin</span>' : ''}${e.active ? '' : ' <span class="chip st-hidden">Off</span>'}</td><td class="muted">${esc(e.username)}</td>
        <td class="r">${r ? r.active : '—'}</td><td class="r">${r ? r.delivered : '—'}</td><td class="r">${r?.onTimePct == null ? '—' : r.onTimePct + '%'}</td><td class="r">${r ? money(r.earn) : '—'}</td>
        <td class="r nowrap"><button class="btn small ghost" data-action="reset-pw" data-id="${esc(e.id)}">Reset password</button>${e.id !== S.me.id ? `<button class="btn small ghost" data-action="toggle-active" data-id="${esc(e.id)}" data-active="${e.active ? '0' : '1'}">${e.active ? 'Switch off' : 'Switch on'}</button><button class="btn small ghost danger" data-action="delete-editor" data-id="${esc(e.id)}">Remove</button>` : ''}</td></tr>`; }).join('')}
    </tbody></table></div>`;
}

function editorView(id) {
  const e = S.editors.find((x) => x.id === id);
  if (!e) return empty('Editor not found.');
  const mine = S.assignments.filter((a) => a.editor_id === id);
  const r = leaderboard(null).find((x) => x.e.id === id) || {};
  return `
    ${header(esc(e.display_name), `Login ID: ${esc(e.username)}`, `<a class="btn" href="#/invoices" data-action="goto-invoice" data-id="${esc(id)}">Open invoice</a>`)}
    <div class="kpis">
      <div class="kpi"><span>In work</span><b>${r.active ?? 0}</b></div>
      <div class="kpi"><span>Approved</span><b>${r.delivered ?? 0}</b></div>
      <div class="kpi"><span>On time</span><b>${r.onTimePct == null ? '—' : r.onTimePct + '%'}</b><small>first drafts within ${S.settings.claim_hours || 24}h</small></div>
      <div class="kpi hl"><span>All time pay</span><b>${money(r.earn)}</b></div>
    </div>
    ${payPanel(e)}
    ${mine.length ? `<div class="grid">${mine.sort((a, b) => new Date(b.claimed_at) - new Date(a.claimed_at)).map(workCard).join('')}</div>` : empty('No videos yet.')}`;
}

function payPanel(e) {
  const clients = S.clients.filter((c) => !c.archived);
  const mineRates = (S.editorRates || []).filter((x) => x.editor_id === e.id);
  const def = S.settings.editor_pay;
  return `
    <section class="panel">
      <h2 class="sec">Pay per client <span>${def == null ? 'no default pay set' : `default ${money(def)} per video`}</span></h2>
      <form class="add-editor" data-form="editor-rate" data-id="${esc(e.id)}"><div class="row">
        <label>Client<select name="client_id" required><option value="">Pick a client</option>${clients.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('')}</select></label>
        <label>Pay per video (₹)<input name="pay" type="number" min="0" step="1" required placeholder="e.g. 700"></label>
        <button class="btn primary" type="submit">Save pay</button>
      </div></form>
      ${mineRates.length ? `<table class="table"><thead><tr><th>Client</th><th class="r">Pay per video</th><th></th></tr></thead><tbody>
        ${mineRates.map((x) => `<tr><td>${esc(S.clients.find((c) => c.id === x.client_id)?.name || x.client_id)}</td><td class="r"><b>${money(x.pay)}</b></td><td class="r"><button class="btn small ghost danger" data-action="clear-rate" data-id="${esc(e.id)}" data-client="${esc(x.client_id)}">Remove</button></td></tr>`).join('')}
      </tbody></table>` : `<p class="muted small">No client pay set. ${def == null ? 'Set it here, or a default in Settings.' : `Every client uses the default ${money(def)}.`}</p>`}
      <p class="muted small">Saving also updates this editor's unpaid videos for that client. Clients not listed use the default.</p>
    </section>`;
}

// ---------- admin: invoices ----------
function invoicesView() {
  const eds = S.editors.filter((e) => e.role === 'editor' || S.assignments.some((a) => a.editor_id === e.id));
  const sel = S.filters.invoiceEditor && eds.some((e) => e.id === S.filters.invoiceEditor) ? S.filters.invoiceEditor : eds[0]?.id;
  const rows = eds.map((e) => { const lines = invoiceLines(e.id, S.month); const tot = lines.reduce((s, { a }) => s + (finalPay(a) || 0), 0); const due = lines.filter(({ a }) => !a.editor_paid).reduce((s, { a }) => s + (finalPay(a) || 0), 0); return { e, n: lines.length, tot, due }; }).filter((r) => r.n);
  return `
    ${header('Invoices', 'Built automatically from claimed videos, by posting month.', monthPicker() + `<button class="btn" data-action="print">Print / Save PDF</button>`)}
    <div class="table-wrap no-print"><table class="table"><thead><tr><th>Editor</th><th class="r">Videos</th><th class="r">Total</th><th class="r">Due</th><th></th></tr></thead><tbody>
      ${rows.length ? rows.map((r) => `<tr class="${r.e.id === sel ? 'sel' : ''}"><td>${esc(r.e.display_name)}</td><td class="r">${r.n}</td><td class="r">${money(r.tot)}</td><td class="r">${money(r.due)}</td><td class="r nowrap"><button class="btn small ghost" data-action="pick-invoice" data-id="${esc(r.e.id)}">View</button><button class="btn small ghost" data-action="pay-all" data-id="${esc(r.e.id)}">Mark all paid</button></td></tr>`).join('') : `<tr><td colspan="5">${empty('No claimed videos this month.')}</td></tr>`}
    </tbody></table></div>
    ${sel ? invoiceView(sel) : ''}`;
}

// ---------- admin: settings ----------
function settingsView() {
  const s = S.settings;
  const editing = S.filters.settingsEdit || {};
  const fmtN = (n, unit = '') => (n == null || n === '' ? '<span class="muted">Not set</span>' : `${esc(String(n))}${unit}`);
  const rulesView = `
    <section class="panel">
      <div class="sec-row"><h2 class="sec">Editor pay and rules</h2><button class="btn small" data-action="settings-edit" data-k="rules">Edit</button></div>
      <dl class="facts">
        <div><dt>Default editor pay per video</dt><dd>${s.editor_pay == null ? '<span class="muted">Not set</span>' : money(s.editor_pay)}</dd></div>
        <div><dt>Late cut</dt><dd>${fmtN(s.late_cut_pct ?? 10, '%')}</dd></div>
        <div><dt>Hours for first draft</dt><dd>${fmtN(s.claim_hours ?? 24, ' hours')}</dd></div>
        <div><dt>Hours for changes</dt><dd>${fmtN(s.revision_hours ?? 24, ' hours')}</dd></div>
      </dl>
      <p class="muted small">Pay per editor per client is set on each editor's page. Clients without one use this default.</p>
    </section>`;
  const clients = S.clients.filter((c) => !c.archived);
  const ratesView = `
    <section class="panel">
      <div class="sec-row"><h2 class="sec">Client budget per video <span>admins only</span></h2><button class="btn small" data-action="settings-edit" data-k="rates">Edit</button></div>
      <dl class="facts">${clients.map((c) => `<div><dt>${esc(c.name)}</dt><dd>${S.rates[c.id] == null ? '<span class="muted">Not set</span>' : money(S.rates[c.id])}</dd></div>`).join('')}</dl>
    </section>`;
  return `
    ${header('Settings', 'Rates and rules. Changes apply to new claims right away.')}
    ${editing.rules ? `<form class="panel" data-form="settings">
      <h2 class="sec">Editor pay and rules</h2>
      <div class="row">
        <label>Default editor pay per video (₹)<input name="editor_pay" type="number" min="0" step="1" value="${s.editor_pay ?? ''}" placeholder="Not set yet"></label>
        <label>Late cut (%)<input name="late_cut_pct" type="number" min="0" max="100" value="${s.late_cut_pct ?? 10}"></label>
        <label>Hours for first draft<input name="claim_hours" type="number" min="1" value="${s.claim_hours ?? 24}"></label>
        <label>Hours for changes<input name="revision_hours" type="number" min="1" value="${s.revision_hours ?? 24}"></label>
      </div>
      <p class="muted small">Pay is locked when an editor claims a video, so changing it later doesn't change videos already claimed.</p>
      <div class="row-actions"><button class="btn primary" type="submit">Save</button><button class="btn ghost" type="button" data-action="settings-cancel" data-k="rules">Cancel</button></div>
    </form>` : rulesView}
    ${editing.rates ? `<form class="panel" data-form="rates">
      <h2 class="sec">Client budget per video <span>admins only</span></h2>
      <div class="rates">${S.clients.filter((c) => !c.archived).map((c) => `<label><span>${esc(c.name)}</span><input name="${esc(c.id)}" type="number" min="0" step="1" value="${S.rates[c.id] ?? ''}" placeholder="Not set"></label>`).join('')}</div>
      <div class="row-actions"><button class="btn primary" type="submit">Save budgets</button><button class="btn ghost" type="button" data-action="settings-cancel" data-k="rates">Cancel</button></div>
    </form>` : ratesView}
    <section class="panel">
      <h2 class="sec">Meteoric portal sync</h2>
      <p class="muted">Clients, videos, scripts and raw files come from the portal. Last sync: <b>${s.last_sync ? esc(fmtDateTime(s.last_sync)) : 'never'}</b>.</p>
      <button class="btn" data-action="sync">Sync now</button>
    </section>
    ${api.mode === 'demo' ? `<section class="panel"><h2 class="sec">Preview</h2><p class="muted">Start the sample data over.</p><button class="btn ghost" data-action="reset-demo">Reset preview data</button></section>` : ''}`;
}

// ---------- video drawer ----------
function linkList(links, emptyMsg) {
  if (!links?.length) return `<p class="muted">${esc(emptyMsg)}</p>`;
  return `<ul class="links">${links.map((l, i) => `<li><a href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener">📁 ${esc(l.name || `File ${i + 1}`)}</a></li>`).join('')}</ul>`;
}

async function openVideo(id) {
  const v = videoById(id);
  if (!v) return;
  const a = assignmentFor(id);
  const mine = a && a.editor_id === S.me.id;
  let history = [];
  if (a && (isAdmin() || mine)) { try { history = await api.events(a.id); } catch { /* ignore */ } }
  const tl = a && ['claimed', 'changes'].includes(a.status) ? timeLeft(a.due_at) : null;
  const inPool = !a && S.pool.some((p) => p.id === id);
  drawer(`
    <div class="drawer-head"><div><span class="client-tag">${esc(clientName(v.client_id))}</span><h2>${vLabel(v)} · ${esc(cleanTitle(v.title))}</h2></div><button class="icon-btn" data-action="close-drawer" aria-label="Close">✕</button></div>
    <div class="facts">
      <div><span>Posting</span><b>${esc(fmtDate(v.post_date))}</b></div>
      <div><span>Format</span><b>${esc(v.format || '—')}</b></div>
      <div><span>Portal</span><b>${esc(PORTAL[v.portal_status] || v.portal_status || '—')}</b></div>
      <div><span>Status</span>${chip(workStatus(v))}</div>
      ${isAdmin() ? `<div><span>Client pays</span><b>${money(S.rates[v.client_id])}</b></div>` : ''}
      ${a ? `<div><span>Editor</span><b>${esc(a.editor_name)}</b></div>` : ''}
      ${a && (isAdmin() || mine) ? `<div><span>Editor pay</span><b>${money(finalPay(a))}</b>${a.late ? `<small class="neg">−${S.settings.late_cut_pct}% late</small>` : ''}</div>` : !a ? `<div><span>Editor pay</span><b>${money(S.settings.editor_pay)}</b></div>` : ''}
      ${tl ? `<div><span>Due</span><b class="timer ${tl.late ? 'late' : tl.urgent ? 'urgent' : ''}" data-due="${esc(a.due_at)}">${esc(tl.text)}</b></div>` : ''}
    </div>

    ${inPool && !isAdmin() ? `<div class="claim-box"><p>First draft due ${S.settings.claim_hours || 24} hours after you claim. Late = ${S.settings.late_cut_pct || 10}% less pay. <b>You can't hand it back once claimed.</b></p>${(v.raw_links || []).length ? `<button class="btn primary wide" data-action="claim" data-id="${esc(id)}">Claim this video</button>` : `<button class="btn wide" disabled>Waiting for footage</button>`}</div>` : ''}
    ${!a && isAdmin() ? `<div class="claim-box">${(v.raw_links || []).length ? '' : '<p class="warn small">No raw files yet. Add them below before assigning, or assign now and send them yourself.</p>'}<div class="row"><select id="assign-to"><option value="">Assign to an editor…</option>${S.editors.filter((e) => e.active).sort((a, b) => (a.role === 'admin') - (b.role === 'admin') || a.display_name.localeCompare(b.display_name)).map((e) => `<option value="${esc(e.id)}">${esc(e.display_name)}${e.role === 'admin' ? ' (admin)' : ''}</option>`).join('')}</select><button class="btn primary" data-action="assign" data-id="${esc(id)}">Assign</button></div></div>` : ''}

    ${a && a.status === 'changes' && a.latest_notes ? `<div class="notes"><b>Changes from client</b><p>${esc(a.latest_notes)}</p></div>` : ''}
    ${mine && ['claimed', 'changes'].includes(a.status) ? `
      <form class="submit-box" data-form="submit" data-id="${esc(a.id)}">
        <label>Frame.io link<input name="link" type="url" required placeholder="https://f.io/…"></label>
        <label>Note (optional)<input name="note" placeholder="Anything the team should know"></label>
        <button class="btn primary wide" type="submit">${a.status === 'changes' ? 'Submit changes' : 'Submit first draft'}</button>
      </form>` : ''}
    ${a?.latest_link && (isAdmin() || mine) ? `<a class="btn ghost wide" href="${esc(safeUrl(a.latest_link))}" target="_blank" rel="noopener">▶ Latest draft on Frame.io</a>` : ''}
    ${a && isAdmin() ? `
      <div class="admin-actions">
        ${['submitted'].includes(a.status) ? `<button class="btn green" data-action="review" data-do="green_light" data-id="${esc(a.id)}">Green light (sent to client)</button>` : ''}
        ${['submitted', 'with_client', 'approved'].includes(a.status) ? `<button class="btn warn-btn" data-action="changes-open" data-id="${esc(a.id)}">Send changes</button>` : ''}
        ${['submitted', 'with_client'].includes(a.status) ? `<button class="btn primary" data-action="review" data-do="approve" data-id="${esc(a.id)}">Approve</button>` : ''}
        <label class="check"><input type="checkbox" data-action="flag" data-field="client_paid" data-id="${esc(a.id)}" ${a.client_paid ? 'checked' : ''}> Client paid</label>
        <label class="check"><input type="checkbox" data-action="flag" data-field="editor_paid" data-id="${esc(a.id)}" ${a.editor_paid ? 'checked' : ''}> Editor paid</label>
        <button class="btn small ghost danger" data-action="release" data-id="${esc(a.id)}">Take back to pool</button>
      </div>` : ''}

    ${v.topic_on_top ? `<h3 class="dh">Topic on top</h3><p class="tot">“${esc(v.topic_on_top)}”</p>` : ''}
    <div class="notes calm ask"><b>Editor brief and references</b><p>Ask Rohit or Jashan personally before you start editing. They'll send you the brief and references directly.</p></div>
    ${isAdmin() ? `<label class="check"><input type="checkbox" data-action="in-pool" data-id="${esc(id)}" ${v.in_pool ? 'checked' : ''}> Show this video in the topic pool</label>` : ''}
    <h3 class="dh">Raw files</h3>${linkList(v.raw_links, 'Raw files not uploaded yet.')}
    ${isAdmin() ? `<details class="admin-edit" ${(v.raw_links || []).length && v.script ? '' : 'open'}><summary>Add script or raw files yourself</summary>
      <form data-form="video-extra" data-id="${esc(id)}">
        <label>Raw file links <small class="muted">one link per line (Drive, Dropbox, WeTransfer…)</small><textarea name="raw" rows="3" placeholder="https://drive.google.com/…">${esc((v.extra_raw_links || []).map((l) => l.url).join('\n'))}</textarea></label>
        <label>Script <small class="muted">${v.portal_script ? 'replaces the portal script for editors' : 'the portal has no script'}</small><textarea name="script" rows="6" placeholder="Paste the script">${esc(v.script_override || '')}</textarea></label>
        <button class="btn primary" type="submit">Save</button>
      </form>
    </details>` : ''}
    ${v.portal_draft && isAdmin() ? `<p class="muted small">Portal draft: <a class="link" href="${esc(safeUrl(v.portal_draft))}" target="_blank" rel="noopener">${esc(v.portal_draft)}</a></p>` : ''}
    <h3 class="dh">Script ${v.script ? `<button class="btn small ghost" data-action="copy-script" data-id="${esc(id)}">Copy</button>` : ''}</h3>
    <div class="pre script">${v.script ? esc(v.script) : '<span class="muted">No script on the portal yet.</span>'}</div>
    ${v.caption ? `<h3 class="dh">Caption</h3><div class="pre">${esc(v.caption)}</div>` : ''}
    ${history.length ? `<h3 class="dh">History</h3><ol class="history">${history.map((e) => `<li><b>${esc({ claimed: 'Claimed', submitted: 'Draft submitted', green_light: 'Sent to client', changes: 'Changes requested', approved: 'Approved', released: 'Taken back', assigned: 'Assigned', imported: 'Imported' }[e.kind] || e.kind)}</b> · ${esc(e.actor_name || '')} · <span class="muted">${esc(fmtDateTime(e.at))}</span>${e.notes ? `<p>${esc(e.notes)}</p>` : ''}${e.link ? `<a class="link" href="${esc(safeUrl(e.link))}" target="_blank" rel="noopener">${esc(e.link)}</a>` : ''}</li>`).join('')}</ol>` : ''}
  `);
  $('#drawer').dataset.video = id;
}

// ---------- events ----------
document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-action], [data-href]');
  if (!el) return;
  if (el.dataset.href && !el.dataset.action) { location.hash = el.dataset.href; return; }
  const { action, id } = el.dataset;
  const isCheckbox = el.tagName === 'INPUT' && el.type === 'checkbox';
  if (!isCheckbox) e.preventDefault();

  switch (action) {
    case 'logout': await api.signOut(); S.me = null; closeDrawer(); location.hash = ''; render(); break;
    case 'month': S.month = shiftMonth(S.month, Number(el.dataset.k)); render(); break;
    case 'open-video': openVideo(id); break;
    case 'close-drawer': closeDrawer(); break;
    case 'print': try { window.print(); } catch { toast('Printing is not available here. Open the site in your browser.', 'err'); } break;
    case 'filter-overdue': S.filters.videos = { status: 'overdue' }; location.hash = '#/videos'; render(); break;
    case 'claim': {
      const v = videoById(id);
      modal(`
        <h2>Claim ${vLabel(v)}?</h2>
        <p><b>${esc(clientName(v.client_id))}</b> · ${esc(cleanTitle(v.title))}</p>
        <ul class="rules"><li>Your first draft is due in <b>${S.settings.claim_hours || 24} hours</b>.</li><li>If it's late, your pay for this video drops <b>${S.settings.late_cut_pct || 10}%</b>.</li><li><b>Once claimed, you can't hand it back.</b> You have to finish it.</li><li>Ask Rohit or Jashan personally for the editor brief and references.</li></ul>
        <div class="modal-actions"><button class="btn ghost" data-action="close-modal">Cancel</button><button class="btn primary" data-action="claim-yes" data-id="${esc(id)}">Yes, claim it</button></div>`);
      break;
    }
    case 'claim-yes': await act(() => api.claim(id), 'Claimed. The 24-hour timer has started.').then(async () => { closeModal(); closeDrawer(); await loadAll(); location.hash = '#/my'; render(); }).catch(() => {}); break;
    case 'close-modal': closeModal(); break;
    case 'assign-open': openVideo(id); break;
    case 'assign': {
      const ed = $('#assign-to')?.value;
      if (!ed) { toast('Pick an editor first', 'err'); break; }
      await act(() => api.assign(id, ed), 'Assigned.').then(refresh).catch(() => {});
      break;
    }
    case 'review': await act(() => api.review(id, el.dataset.do), el.dataset.do === 'approve' ? 'Approved.' : 'Marked as with client.').then(refresh).catch(() => {}); break;
    case 'changes-open':
      modal(`<h2>Send changes to the editor</h2><p class="muted">Paste what the client asked for. The editor gets ${S.settings.revision_hours || 24} hours, with no pay cut.</p>
        <form data-form="changes" data-id="${esc(id)}"><textarea name="notes" rows="6" required placeholder="e.g. 0:12 make the logo bigger, cut the last line"></textarea>
        <div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Cancel</button><button class="btn warn-btn" type="submit">Send back to editor</button></div></form>`);
      break;
    case 'flag': await act(() => api.setFlag(id, el.dataset.field, el.checked)).then(refresh).catch(() => { el.checked = !el.checked; }); break;
    case 'release':
      modal(`<h2>Take this video back?</h2><p class="muted">It leaves the editor's list and their invoice, and goes back into the topic pool.</p>
        <div class="modal-actions"><button class="btn ghost" data-action="close-modal">Cancel</button><button class="btn primary" data-action="release-yes" data-id="${esc(id)}">Yes, take it back</button></div>`);
      break;
    case 'release-yes':
      await act(() => api.release(id), 'Back in the pool.').then(async () => { closeModal(); closeDrawer(); await refresh(); }).catch(() => {});
      break;
    case 'toggle-group': S.openGroups = { ...(S.openGroups || {}), [el.dataset.k]: !(S.openGroups || {})[el.dataset.k] }; render(); break;
    case 'groups-all': { const tab = (S.filters.videos || {}).tab || 'assigned'; const next = { ...(S.openGroups || {}) }; S.clients.forEach((c) => { next[`${tab}:${c.id}`] = el.dataset.k === 'open'; }); S.openGroups = next; render(); break; }
    case 'videos-tab': S.filters.videos = { ...(S.filters.videos || {}), tab: el.dataset.k }; render(); break;
    case 'client-status': S.filters.clientStatus = el.dataset.k || ''; render(); break;
    case 'settings-edit': S.filters.settingsEdit = { ...(S.filters.settingsEdit || {}), [el.dataset.k]: true }; render(); break;
    case 'settings-cancel': S.filters.settingsEdit = { ...(S.filters.settingsEdit || {}), [el.dataset.k]: false }; render(); break;
    case 'clear-rate': await act(() => api.setEditorRate(id, el.dataset.client, null), 'Pay removed. That client uses the default now.').then(refresh).catch(() => {}); break;
    case 'in-pool': await act(() => api.updateVideo(id, { in_pool: el.checked }), el.checked ? 'Shown in pool.' : 'Hidden from pool.').then(refresh).catch(() => {}); break;
    case 'copy-script': { const v = videoById(id); try { await navigator.clipboard.writeText(v.script || ''); toast('Script copied.'); } catch { toast('Copy not allowed here', 'err'); } break; }
    case 'reset-pw':
      modal(`<h2>New password</h2><form data-form="reset-pw" data-id="${esc(id)}"><label>Password<input name="password" required minlength="6"></label><div class="modal-actions"><button type="button" class="btn ghost" data-action="close-modal">Cancel</button><button class="btn primary" type="submit">Save password</button></div></form>`);
      break;
    case 'toggle-active': await act(() => api.setActive(id, el.dataset.active === '1'), el.dataset.active === '1' ? 'Login switched on.' : 'Login switched off.').then(refresh).catch(() => {}); break;
    case 'delete-editor': {
      const ed = S.editors.find((x) => x.id === id);
      const open = S.assignments.filter((a) => a.editor_id === id && ['claimed', 'changes'].includes(a.status)).length;
      const unpaid = S.assignments.filter((a) => a.editor_id === id && !a.editor_paid).length;
      modal(`<h2>Remove ${esc(ed.display_name)}?</h2>
        <p>Their login <b>${esc(ed.username)}</b> is deleted and they can't log in again.</p>
        <ul class="rules"><li>${open} unfinished video${open === 1 ? '' : 's'} go${open === 1 ? 'es' : ''} back into the topic pool.</li><li>Finished work stays on the client pages under their name.</li>
        ${unpaid ? `<li><b>They have ${unpaid} unpaid video${unpaid === 1 ? '' : 's'} on their invoice.</b> If you still owe them money, use <b>Switch off</b> instead, so their invoice stays until you pay.</li>` : ''}</ul>
        <div class="modal-actions"><button class="btn ghost" data-action="close-modal">Cancel</button><button class="btn primary" data-action="delete-editor-yes" data-id="${esc(id)}">Remove login</button></div>`);
      break;
    }
    case 'delete-editor-yes': await act(() => api.deleteEditor(id), 'Login removed.').then(async () => { closeModal(); await refresh(); }).catch(() => {}); break;
    case 'pick-invoice': S.filters.invoiceEditor = id; render(); break;
    case 'goto-invoice': S.filters.invoiceEditor = id; location.hash = '#/invoices'; break;
    case 'pay-all': {
      const lines = invoiceLines(id, S.month).filter(({ a }) => !a.editor_paid);
      if (!lines.length) { toast('Nothing due.'); break; }
      await act(async () => { for (const { a } of lines) await api.setFlag(a.id, 'editor_paid', true); }, 'Marked as paid.').then(refresh).catch(() => {});
      break;
    }
    case 'sync': await act(() => api.syncNow()).then((r) => { toast(r.preview ? 'Preview: sync works once the site is connected.' : `Synced ${r.videos} videos from ${r.clients} clients.`); return refresh(); }).catch(() => {}); break;
    case 'reset-demo': await api.resetDemo(); await refresh(); toast('Preview data reset.'); break;
  }
});

document.addEventListener('submit', async (e) => {
  const form = e.target.closest('form[data-form]');
  if (!form) return;
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(form));
  const id = form.dataset.id;
  switch (form.dataset.form) {
    case 'login': {
      const err = $('#login-err'); err.textContent = '';
      try { await api.signIn(fd.username, fd.password); try { localStorage.setItem('dgx-last-id', String(fd.username).trim().toLowerCase()); } catch (e) {} await loadAll(); location.hash = ''; render(); }
      catch (x) { err.textContent = x.message; }
      break;
    }
    case 'submit': await act(() => api.submit(id, fd.link, fd.note), 'Submitted. The team has your draft.').then(refresh).catch(() => {}); break;
    case 'changes': await act(() => api.review(id, 'changes', fd.notes), 'Sent back to the editor.').then(() => { closeModal(); return refresh(); }).catch(() => {}); break;
    case 'brief': await act(() => api.updateVideo(id, { brief: fd.brief.trim() || null }), 'Brief saved.').then(refresh).catch(() => {}); break;
    case 'add-editor': await act(() => api.createEditor(fd.username, fd.display_name, fd.password, fd.role), `${fd.role === 'admin' ? 'Admin' : 'Editor'} login created for ${fd.display_name}. Share ID “${fd.username.toLowerCase()}” and the password with them.`).then(refresh).catch(() => {}); break;
    case 'video-extra': {
      const urls = String(fd.raw || '').split(/\s+/).map((x) => x.trim()).filter(Boolean);
      const bad = urls.find((u) => !/^https?:\/\/\S+$/i.test(u));
      if (bad) { toast(`That doesn't look like a link: ${bad}`, 'err'); break; }
      const links = [...new Set(urls)].map((url) => ({ url, name: 'Added by admin' }));
      const script = String(fd.script || '').trim();
      await act(() => api.updateVideo(id, { extra_raw_links: links, script_override: script || null }), 'Saved. Editors see it now.').then(refresh).catch(() => {});
      break;
    }
    case 'editor-rate': await act(() => api.setEditorRate(id, fd.client_id, Number(fd.pay)), 'Pay saved.').then(refresh).catch(() => {}); break;
    case 'reset-pw': await act(() => api.resetPassword(id, fd.password), 'Password changed.').then(closeModal).catch(() => {}); break;
    case 'settings': {
      const n = (x) => (x === '' ? null : Number(x));
      await act(() => api.saveSettings({ editor_pay: n(fd.editor_pay), late_cut_pct: n(fd.late_cut_pct) ?? 10, claim_hours: n(fd.claim_hours) ?? 24, revision_hours: n(fd.revision_hours) ?? 24 }), 'Settings saved.').then(() => { S.filters.settingsEdit = { ...(S.filters.settingsEdit || {}), rules: false }; return refresh(); }).catch(() => {});
      break;
    }
    case 'rates': await act(async () => { for (const [cid, val] of Object.entries(fd)) { if ((S.rates[cid] ?? '') !== (val === '' ? '' : Number(val))) await api.saveRate(cid, val === '' ? null : Number(val)); } }, 'Budgets saved.').then(() => { S.filters.settingsEdit = { ...(S.filters.settingsEdit || {}), rates: false }; return refresh(); }).catch(() => {}); break;
  }
});

document.addEventListener('input', (e) => {
  const el = e.target.closest('[data-filter]');
  if (!el) return;
  const scope = el.closest('[data-scope]').dataset.scope;
  S.filters[scope] = { ...(S.filters[scope] || {}), [el.dataset.filter]: el.type === 'checkbox' ? el.checked : el.value };
  const pos = el.selectionStart;
  render();
  const again = $(`[data-scope="${scope}"] [data-filter="${el.dataset.filter}"]`);
  if (again && el.type === 'search') { again.focus(); try { again.setSelectionRange(pos, pos); } catch { /* */ } }
});

document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); closeDrawer(); } });
window.addEventListener('hashchange', () => { closeDrawer(); S.filters.clientStatus = ''; render(); window.scrollTo(0, 0); });

// Live countdowns
setInterval(() => {
  document.querySelectorAll('[data-due]').forEach((el) => {
    const tl = timeLeft(el.dataset.due);
    if (!tl) return;
    el.textContent = (el.textContent.startsWith('⏱') ? '⏱ ' : '') + tl.text;
    el.classList.toggle('late', tl.late); el.classList.toggle('urgent', tl.urgent);
  });
}, 30000);

// ---------- start ----------
(async function start() {
  try {
    if (cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY) {
      const { createLive } = await import('./data-supabase.js?v=1798349271');
      api = await createLive(cfg);
    } else {
      const { demo } = await import('./data-demo.js');
      api = demo;
    }
    if (await api.session()) await loadAll();
  } catch (e) {
    console.error(e);
    $('#app').innerHTML = `<div class="login"><div class="login-card"><h1>Can't connect</h1><p class="muted">${esc(e.message)}</p></div></div>`;
    return;
  }
  render();
  // Keep data fresh while the page stays open
  setInterval(() => {
    const typing = document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
    const draft = [...document.querySelectorAll('form[data-form] input, form[data-form] textarea')].some((i) => i.type !== 'checkbox' && i.value && !i.defaultValue);
    if (S.me && !document.hidden && !$('#modal') && !S.busy && !typing && !draft) refresh().catch(() => {});
  }, 90000);
})();
