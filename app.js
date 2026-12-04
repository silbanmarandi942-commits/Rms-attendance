'use strict';
const $ = s => document.querySelector(s);
const app = $('#app');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const hrs = n => Number(n).toFixed(2);
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} }
};
let token = store.get('rms_token');
let filters = { emp: '', from: '', to: '' };

function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(t.timer);
  t.timer = setTimeout(() => (t.hidden = true), 4000);
}

async function api(path, body) {
  const res = await fetch('/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
    body: body && JSON.stringify(body)
  }).catch(() => { throw new Error('No connection. Check your internet.'); });
  const data = await res.json().catch(() => ({ error: 'Server error.' }));
  if (!res.ok) {
    if (res.status === 401 && token && !path.includes('login')) { setToken(null); authView(); }
    throw Object.assign(new Error(data.error), { status: res.status });
  }
  return data;
}
function setToken(t) { token = t; store.set('rms_token', t); $('#logout').hidden = !t; }

// In-page dialogs: native prompt/alert/confirm are blocked in many APK wrappers
function ask(message, { input, value = '', cancel = true } = {}) {
  return new Promise(resolve => {
    const box = document.createElement('div');
    box.className = 'modal';
    box.innerHTML = `<form class="card"><p>${esc(message)}</p>
      ${input === 'area' ? `<textarea rows="8" readonly>${esc(value)}</textarea>` : input ? '<input inputmode="decimal" aria-label="Value">' : ''}
      <div class="actions"><button>OK</button>${cancel ? '<button type="button" class="ghost">Cancel</button>' : ''}</div></form>`;
    const done = v => { box.remove(); resolve(v); };
    box.querySelector('form').onsubmit = e => { e.preventDefault(); done(input === true ? box.querySelector('input').value : true); };
    if (cancel) box.querySelector('.ghost').onclick = () => done(null);
    document.body.append(box);
  });
}

function onSubmit(id, fn) {
  const form = $(id);
  form.addEventListener('submit', async ev => {
    ev.preventDefault();
    const btn = form.querySelector('button:not([type=button])');
    btn.disabled = true;
    try { await fn(Object.fromEntries(new FormData(form)), form); }
    catch (e) { toast(e.message); }
    btn.disabled = false;
  });
}

const field = (label, name, type = 'text', extra = '') =>
  `<label>${label}<input name="${name}" type="${type}" ${extra} required></label>`;
const PW_HINT = '<p class="muted">8+ characters with uppercase, lowercase, number and special character.</p>';

/* ---------- Login / register / reset ---------- */
const ROUTES = { emp: '#/login', admin: '#/admin', reg: '#/register', reset: '#/verify-otp' };
const routeTab = () => Object.keys(ROUTES).find(k => ROUTES[k] === location.hash) || 'emp';
function authView(tab = 'emp') {
  history.replaceState(null, '', ROUTES[tab]);
  $('#logout').hidden = true;
  const forms = {
    emp: `<h2>Employee login</h2><form id="f">
        ${field('Employee ID or email', 'login', 'text', 'autocomplete="username"')}
        ${field('Password', 'password', 'password', 'autocomplete="current-password"')}
        <button class="wide">Log in</button></form>
        <p><button class="ghost wide" data-tab="reset">Forgot password (verify OTP)</button></p>`,
    admin: `<h2>Admin login</h2><form id="f">
        ${field('Admin email', 'email', 'email')}
        ${field('6-digit PIN', 'pin', 'password', 'inputmode="numeric" pattern="[0-9]{6}" maxlength="6"')}
        <button class="wide">Unlock admin</button></form>`,
    reg: `<h2>Register</h2><form id="f">
        ${field('Employee ID', 'empId')}
        ${field('Full name', 'name')}
        ${field('Email', 'email', 'email')}
        <label>Role<select name="role"><option value="employee">Employee</option><option value="admin">Admin</option></select></label>
        ${field('Password', 'password', 'password', 'autocomplete="new-password" minlength="8"')}
        ${PW_HINT}<button class="wide">Create account</button></form>`,
    reset: `<h2>OTP verification</h2><p class="muted">Ask your admin for a 6-digit OTP. It lasts 10 minutes.</p><form id="f">
        ${field('Registered email', 'email', 'email')}
        ${field('OTP', 'otp', 'text', 'inputmode="numeric" maxlength="6"')}
        ${field('New password', 'password', 'password', 'autocomplete="new-password"')}
        ${PW_HINT}<button class="wide">Verify OTP and change password</button></form>`
  };
  const on = t => (tab === t ? 'on' : '');
  app.innerHTML = `<div class="narrow"><div class="tabs">
      <button class="${on('emp')}" data-tab="emp">Employee</button>
      <button class="${on('admin')}" data-tab="admin">Admin</button>
      <button class="${on('reg')}" data-tab="reg">Register</button>
    </div><div class="card">${forms[tab]}</div></div>`;
  app.querySelectorAll('[data-tab]').forEach(b => (b.onclick = () => (location.hash = ROUTES[b.dataset.tab])));
  onSubmit('#f', async data => {
    if (tab === 'reg' || tab === 'reset') {
      const r = await api(tab === 'reg' ? 'register' : 'reset-password', data);
      authView('emp'); toast(r.message);
    } else {
      const r = await api(tab === 'admin' ? 'admin-login' : 'login', data);
      setToken(r.token); await load();
    }
  });
}

/* ---------- Shared pieces ---------- */
const stats = s => `<div class="stats">
  <div class="card"><span class="muted">Total Present Days</span><b>${s.presentDays}</b></div>
  <div class="card"><span class="muted">Total Absent Days</span><b>${s.absentDays}</b></div>
  <div class="card"><span class="muted">Total Working Hours</span><b>${hrs(s.hours)}</b></div>
  <div class="card"><span class="muted">Total Payable Earnings</span><b>${money(s.earnings)}</b></div></div>`;

const entryRow = (e, admin) => `<div class="row">
  <div class="top"><strong>${admin ? esc(e.name) + ' (' + esc(e.empId) + ')' : esc(e.inDate)}</strong>
    <strong>${e.status === 'Absent' ? 'Absent' : money(e.earnings)}</strong></div>
  <div class="muted">${e.status === 'Absent'
    ? esc(e.inDate)
    : `In ${esc(e.inDate)} ${esc(e.inTime)}<br>Out ${esc(e.outDate)} ${esc(e.outTime)}<br>${hrs(e.minutes / 60)} h × ${money(e.rate)}`}</div>
  ${admin ? `<div class="actions">
    ${e.status === 'Present' ? `<button class="ghost" data-erate="${esc(e.id)}">Edit rate</button>` : ''}
    <button class="ghost" data-edel="${esc(e.id)}">Delete</button></div>` : ''}</div>`;

/* ---------- Employee dashboard ---------- */
function employeeView({ user, entries, summary }) {
  app.innerHTML = `
    <p><strong>${esc(user.name)}</strong> <span class="muted">${esc(user.empId)}</span></p>
    ${stats(summary)}
    <div class="card"><h2>Add attendance</h2><form id="shift">
      <label>Status<select name="status" id="status"><option>Present</option><option>Absent</option></select></label>
      <div class="two">${field('<span id="inLabel">In Date</span>', 'inDate', 'date', `value="${today()}"`)}
        <span class="p">${field('In Time', 'inTime', 'time')}</span></div>
      <div class="two p">${field('Out Date', 'outDate', 'date', `value="${today()}"`)}${field('Out Time', 'outTime', 'time')}</div>
      <div class="p">${field('Hourly Rate (₹)' + (user.rate ? ' – set by admin' : ''), 'rate', 'number',
        `step="any" min="0.01" inputmode="decimal" value="${esc(user.rate ?? store.get('rms_rate') ?? '')}" ${user.rate ? 'readonly' : ''}`)}</div>
      <p class="p" id="preview"></p>
      <button class="wide">Save</button></form></div>
    <div class="card"><h2>Shift history</h2>${entries.map(e => entryRow(e)).join('') || '<p class="muted">No entries yet.</p>'}</div>
    <div class="card"><details><summary>Change password</summary><form id="pw">
      ${field('Current password', 'current', 'password')}${field('New password', 'password', 'password')}
      ${PW_HINT}<button class="wide">Update password</button></form></details></div>`;

  const form = $('#shift');
  const preview = () => {
    const f = Object.fromEntries(new FormData(form));
    const mins = (Date.parse(`${f.outDate}T${f.outTime}Z`) - Date.parse(`${f.inDate}T${f.inTime}Z`)) / 60000;
    const rate = Math.round(Number(f.rate) * 100);
    $('#preview').textContent = mins > 0 && mins <= 1440 && rate > 0
      ? `Total: ${hrs(mins / 60)} h · ${money(Math.round(mins * rate / 60) / 100)}` : '';
  };
  form.addEventListener('input', preview);
  $('#status').onchange = () => {
    const absent = $('#status').value === 'Absent';
    form.querySelectorAll('.p').forEach(el => {
      el.hidden = absent;
      el.querySelectorAll('input').forEach(i => (i.disabled = absent));
    });
    $('#inLabel').textContent = absent ? 'Date' : 'In Date';
  };
  onSubmit('#shift', async data => {
    await api('entry', data);
    if (data.rate) store.set('rms_rate', data.rate);
    await load(); toast('Saved.');
  });
  onSubmit('#pw', async data => {
    const r = await api('change-password', data);
    setToken(null); authView(); toast(r.message);
  });
}

/* ---------- Admin dashboard ---------- */
async function adminView() {
  const { users, entries, summary } = await api('admin/data?' + new URLSearchParams(filters));
  app.innerHTML = `
    <h2>Admin dashboard</h2>
    <div class="card"><h2>Filter</h2><form id="filter">
      <label>Employee<select name="emp"><option value="">All employees</option>
        ${users.map(u => `<option value="${esc(u.id)}" ${filters.emp === u.id ? 'selected' : ''}>${esc(u.name)} (${esc(u.empId)})</option>`).join('')}
      </select></label>
      <div class="two">
        <label>From<input type="date" name="from" value="${esc(filters.from)}"></label>
        <label>To<input type="date" name="to" value="${esc(filters.to)}"></label></div>
      <div class="two"><button>Apply</button><button type="button" class="ghost" id="clear">Clear</button></div>
    </form></div>
    ${stats(summary)}
    <div class="card"><h2>Employees</h2>${users.map(u => `<div class="row">
      <div class="top"><strong>${esc(u.name)} <span class="muted">${esc(u.empId)}</span></strong><span class="muted">${esc(u.status)}</span></div>
      <div class="muted">${esc(u.email)}<br>Rate: ${u.rate ? money(u.rate) : 'not set'} · Present ${u.summary.presentDays} · Absent ${u.summary.absentDays} · ${hrs(u.summary.hours)} h · ${money(u.summary.earnings)}</div>
      <div class="actions">
        ${u.status !== 'approved' ? `<button data-user="${esc(u.id)}" data-act="approve">Approve</button>`
          : `<button class="ghost" data-user="${esc(u.id)}" data-act="disable">Disable</button>`}
        <button class="ghost" data-user="${esc(u.id)}" data-act="rate">Set rate</button>
        <button class="ghost" data-user="${esc(u.id)}" data-act="otp">Reset OTP</button>
      </div></div>`).join('') || '<p class="muted">No registrations yet.</p>'}</div>
    <div class="card"><h2>Attendance log</h2>
      <div class="actions"><button id="csvPay">Payroll CSV</button><button class="ghost" id="csvLog">Detailed CSV</button><button class="ghost" id="csvText">Show payroll text</button></div>
      ${entries.map(e => entryRow(e, true)).join('') || '<p class="muted">No entries.</p>'}</div>`;

  onSubmit('#filter', async data => { filters = data; await adminView(); });
  $('#clear').onclick = () => { filters = { emp: '', from: '', to: '' }; run(adminView); };

  app.querySelectorAll('[data-user]').forEach(b => (b.onclick = () => run(async () => {
    const body = { id: b.dataset.user, action: b.dataset.act };
    if (body.action === 'rate') {
      const v = await ask('Hourly rate in ₹ (e.g. 58.33). Leave empty to unset.', { input: true });
      if (v === null) return;
      body.rate = v.trim();
    }
    const r = await api('admin/user', body);
    if (r.otp) await ask('OTP: ' + r.otp + ' (give it only to this employee; valid 10 minutes)', { cancel: false });
    await adminView();
  })));
  app.querySelectorAll('[data-erate]').forEach(b => (b.onclick = () => run(async () => {
    const rate = await ask('New hourly rate for this shift (₹)', { input: true });
    if (rate === null) return;
    await api('admin/entry', { id: b.dataset.erate, rate: rate.trim() });
    await adminView();
  })));
  app.querySelectorAll('[data-edel]').forEach(b => (b.onclick = () => run(async () => {
    if (!(await ask('Delete this entry permanently?'))) return;
    await api('admin/entry', { id: b.dataset.edel, action: 'delete' });
    await adminView();
  })));

  const range = `${filters.from || 'start'}_to_${filters.to || today()}`;
  const payroll = [
    ['Employee ID', 'Name', 'Email', 'Present Days', 'Absent Days', 'Hours', 'Payable (INR)'],
    ...users.filter(u => !filters.emp || u.id === filters.emp).map(u => [u.empId, u.name, u.email,
      u.summary.presentDays, u.summary.absentDays, hrs(u.summary.hours), u.summary.earnings.toFixed(2)])
  ];
  $('#csvPay').onclick = () => csv(`payroll_${range}.csv`, payroll);
  $('#csvText').onclick = () => ask('Long-press to copy, then paste into a sheet.', { input: 'area', value: toCsv(payroll), cancel: false });
  $('#csvLog').onclick = () => csv(`attendance_${range}.csv`, [
    ['Employee ID', 'Name', 'Status', 'In Date', 'In Time', 'Out Date', 'Out Time', 'Hours', 'Rate', 'Earnings (INR)'],
    ...entries.map(e => [e.empId, e.name, e.status, e.inDate, e.inTime, e.outDate, e.outTime,
      hrs(e.minutes / 60), e.rate, e.earnings.toFixed(2)])
  ]);
}

function toCsv(rows) {
  // A leading quote stops spreadsheet apps running user text as a formula
  const cell = v => '"' + String(v).replace(/^([=+\-@\t\r])/, "'$1").replace(/"/g, '""') + '"';
  return rows.map(r => r.map(cell).join(',')).join('\r\n');
}
function csv(filename, rows) {
  const blob = new Blob(['\ufeff' + toCsv(rows)], { type: 'text/csv' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------- Startup ---------- */
const run = fn => fn().catch(e => toast(e.message));

async function load() {
  if (!token) return authView(routeTab());
  history.replaceState(null, '', location.pathname);
  try {
    const me = await api('me');
    $('#logout').hidden = false;
    if (me.role === 'admin') await adminView(); else employeeView(me);
  } catch (e) {
    // Keep the saved session on network errors; only a 401 logs out (no redirect loops)
    if (e.status !== 401) {
      app.innerHTML = `<div class="card narrow"><p>${esc(e.message)}</p><button class="wide" id="retry">Retry</button></div>`;
      $('#retry').onclick = load;
    }
  }
}

const setTheme = t => { document.documentElement.dataset.theme = t; store.set('rms_theme', t); };
setTheme(store.get('rms_theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
$('#theme').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
$('#logout').onclick = async () => {
  await api('logout', {}).catch(() => {});
  setToken(null); filters = { emp: '', from: '', to: '' }; authView();
};
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
window.addEventListener('hashchange', () => { if (!token) authView(routeTab()); });
load();
