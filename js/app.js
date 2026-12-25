import { auth, db, fb } from './firebase.js';
import { findCurrency, searchCurrencies, loadRates, cachedRates, convert, fmt } from './currencies.js';

// ====================================================================
// Constants & state
// ====================================================================
const EMAIL_DOMAIN = 'users.family-budget.example.com'; // hidden; users only see usernames
const RESERVED = ['family', 'total'];
const NAME_RE = /^[A-Za-z0-9_-]{1,20}$/;
const CODE_RE = /^[A-Z0-9]{4,12}$/;
const BROWSER_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const DEFAULT_PREFS = {
  mode: 'yearly',          // 'yearly' | 'holiday' (top-bar toggle)
  theme: 'light', fontSize: 'm', bold: false,
  displayCur: null,        // currency tables are shown in (null = main currency)
  addCur: null,            // currency used on the Add tab (null = main currency)
  addCat: null, addAction: 'add',
  favs: [],                // favourite currencies (max 3)
  sheetMonth: null,        // 'YYYY-MM' shown on the Spreadsheet tab
  histYearView: 'year',    // 'year' | 'month' in History
  open: { profile: true, display: false, admin: false },
  lowData: false,          // low data mode: nothing sent/received until synced
  updatedAt: 0,
};
const LOW_DATA_TABS = ['home', 'add', 'settings'];
const lowData = () => !!S.prefs.lowData;

const TABS = [
  { id: 'home', label: 'Home', icon: '🏠' },
  { id: 'sheet', label: 'Spreadsheet', icon: '📊' },
  { id: 'history', label: 'History', icon: '🗂️' },
  { id: 'add', label: 'Add', icon: '➕' },
  { id: 'settings', label: 'Settings', icon: '⚙️' },
];

const S = {
  user: null, profile: null, gid: null, group: null,
  members: [], holidays: [], yearEntries: [], holEntries: [],
  loaded: {}, rates: null, prefs: structuredClone(DEFAULT_PREFS), prefsFromDoc: false,
  unsubs: {}, year: null, holId: null, lastDay: null,
  tab: 'home', shell: false, pending: false,
  addDraft: '', addReason: '', hist: { q: '', year: null, sel: null, month: null }, histCache: {},
  authView: 'login', authMsg: '', busy: false,
};

// ====================================================================
// Small helpers
// ====================================================================
const app = document.getElementById('app');
const $ = (sel, root = document) => root.querySelector(sel);

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (['value', 'checked', 'selected', 'disabled', 'open'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

let toastTimer;
function toast(msg, kind = '') {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast ${kind}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}

function errMsg(e) {
  const map = {
    'auth/invalid-credential': 'Wrong username or password.',
    'auth/wrong-password': 'Wrong password.',
    'auth/user-not-found': 'No account with that username.',
    'auth/too-many-requests': 'Too many attempts. Wait a few minutes and try again.',
    'auth/weak-password': 'Password must be at least 6 characters.',
    'auth/email-already-in-use': 'That username is unavailable.',
    'auth/network-request-failed': 'No internet connection.',
    'auth/requires-recent-login': 'Please log out and back in, then try again.',
    'permission-denied': "You don't have permission to do that.",
    'unavailable': "Can't reach the server. Check your connection.",
  };
  return map[e?.code] || e?.message || String(e);
}

function randomCode(n) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return [...bytes].map(b => chars[b % chars.length]).join('');
}

const round = n => Math.round(n * 10000) / 10000;

function parseAmount(s) {
  s = String(s || '').replace(/\s/g, '');
  if (s.includes(',') && s.includes('.')) s = s.replace(/,/g, '');
  else s = s.replace(',', '.');
  if (!/^\d*\.?\d*$/.test(s) || s === '' || s === '.') return NaN;
  return Number(s);
}

// ---- Dates (all "day keys" are YYYY-MM-DD in the group's timezone) ----
const tz = () => S.group?.timezone || BROWSER_TZ;
function dayKey(date, zone) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const g = t => parts.find(p => p.type === t).value;
  return `${g('year')}-${g('month')}-${g('day')}`;
}
const today = () => dayKey(new Date(), tz());
const thisYear = () => Number(today().slice(0, 4));
const utc = k => new Date((k.length === 7 ? `${k}-01` : k) + 'T00:00:00Z');
function addDays(k, n) { const d = utc(k); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function dayRange(a, b) { const out = []; for (let k = a; k <= b && out.length < 1500; k = addDays(k, 1)) out.push(k); return out; }
function monthEnd(ym) { const [y, m] = ym.split('-').map(Number); return `${ym}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`; }
const minKey = (a, b) => (a < b ? a : b);
const fmtDay = k => utc(k).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const fmtShort = k => utc(k).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const fmtLong = k => utc(k).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const fmtMonth = (k, month = 'long') => utc(k).toLocaleDateString(undefined, { month, year: 'numeric', timeZone: 'UTC' });
const monthName = k => utc(k).toLocaleDateString(undefined, { month: 'long', timeZone: 'UTC' });
const monthsOfYear = (y, upTo = 12) => Array.from({ length: upTo }, (_, i) => `${y}-${String(i + 1).padStart(2, '0')}`);

// ---- Preferences (saved locally and to the account, so they follow you) ----
const prefsKey = () => `budget.prefs.${S.user.uid}`;
function mergePrefs(...ps) {
  const out = structuredClone(DEFAULT_PREFS);
  for (const p of ps) if (p) Object.assign(out, p, { open: { ...out.open, ...(p.open || {}) } });
  return out;
}
let prefTimer;
function setPref(k, v) {
  S.prefs[k] = v;
  S.prefs.updatedAt = Date.now();
  localStorage.setItem(prefsKey(), JSON.stringify(S.prefs));
  if (['theme', 'fontSize', 'bold'].includes(k)) applyDisplay();
  clearTimeout(prefTimer);
  prefTimer = setTimeout(() => {
    if (S.user && S.profile && !lowData()) fb.updateDoc(fb.doc(db, 'users', S.user.uid), { prefs: S.prefs }).catch(() => {});
  }, 1500);
}
function applyDisplay(p = S.prefs) {
  const d = document.documentElement;
  d.dataset.theme = p.theme;
  d.dataset.font = p.fontSize;
  d.dataset.bold = p.bold ? '1' : '0';
  localStorage.setItem('budget.display', JSON.stringify({ theme: p.theme, fontSize: p.fontSize, bold: p.bold }));
}

// ---- Group / money helpers ----
const myMember = () => S.members.find(m => m.uid === S.user?.uid) || null;
const amAdmin = () => !!myMember()?.admin;
const mainCur = () => S.group?.mainCurrency || 'USD';
const hasRate = c => !S.rates || !!S.rates.rates?.[c];
function displayCur() {
  const want = S.prefs.displayCur || mainCur();
  return want === mainCur() || S.rates?.rates?.[want] ? want : mainCur();
}
function amountIn(e, cur) {
  const from = e.cur || mainCur();
  return from === cur ? e.amount : convert(e.amount, from, cur, S.rates?.rates);
}
const activeHoliday = () => S.group?.activeHoliday || null;

// Columns: every member (in join order), anyone who has entries but left, then Family.
function categories(entries = []) {
  const cols = S.members.map(m => ({ key: m.usernameLower, name: m.username }));
  const keys = new Set(cols.map(c => c.key));
  for (const e of entries) {
    if (e.cat !== 'family' && !keys.has(e.cat)) { keys.add(e.cat); cols.push({ key: e.cat, name: e.catName || e.cat }); }
  }
  cols.push({ key: 'family', name: 'Family' });
  return cols;
}

// rowKey(entry) → Map(rowKey → {cat: total})
function tally(entries, rowKey, cur) {
  const m = new Map();
  let missing = 0;
  for (const e of entries) {
    const v = amountIn(e, cur);
    if (v == null) { missing++; continue; }
    const rk = rowKey(e);
    const row = m.get(rk) || {};
    row[e.cat] = (row[e.cat] || 0) + v;
    m.set(rk, row);
  }
  return { m, missing };
}

function avatar(name = '?', photo = null, cls = '') {
  if (photo) return h('img', { class: `avatar ${cls}`, src: photo, alt: '' });
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return h('span', { class: `avatar ${cls}`, style: `--hue:${hash % 360}` }, name.slice(0, 2).toUpperCase());
}

// ---- Dialog ----
function ask({ title, message = null, input = null, ok = 'OK', cancel = 'Cancel', danger = false }) {
  return new Promise(resolve => {
    let settled = false;
    const done = v => { if (!settled) { settled = true; resolve(v); } dlg.close(); };
    const inp = input ? h('input', { type: 'text', value: input.value || '', placeholder: input.placeholder || '', maxlength: input.maxlength || 60 }) : null;
    const dlg = h('dialog', { class: 'dlg' },
      h('form', { onsubmit: e => { e.preventDefault(); done(inp ? inp.value.trim() : true); } },
        h('h3', null, title),
        message ? (message instanceof Node ? message : h('p', null, message)) : null,
        inp,
        h('div', { class: 'row end' },
          cancel ? h('button', { type: 'button', class: 'btn ghost', onclick: () => done(null) }, cancel) : null,
          h('button', { type: 'submit', class: danger ? 'btn danger' : 'btn primary' }, ok))));
    dlg.addEventListener('close', () => { if (!settled) { settled = true; resolve(null); } dlg.remove(); });
    document.body.append(dlg);
    dlg.showModal();
    if (inp) { inp.focus(); inp.select(); }
  });
}

// ====================================================================
// Currency picker (search by country or code, top 5, up to 3 favourites)
// ====================================================================
function currencyPicker({ value, onChange, label = null }) {
  const wrap = h('div', { class: 'cur-picker' });
  const cur = findCurrency(value);
  const btn = h('button', { type: 'button', class: 'cur-btn', 'aria-haspopup': 'listbox' },
    label ? h('span', { class: 'muted' }, label) : null,
    h('b', null, cur.code), h('span', { class: 'cur-name' }, cur.name), h('span', { class: 'chev' }, '▾'));
  wrap.append(btn);
  let pop = null;

  const close = () => {
    if (!pop) return;
    pop.remove(); pop = null;
    document.removeEventListener('mousedown', outside, true);
    if (S.pending) setTimeout(flushPending, 50);
  };
  const outside = e => { if (!wrap.contains(e.target)) close(); };

  btn.addEventListener('click', () => {
    if (pop) return close();
    const input = h('input', { type: 'search', class: 'cur-search', placeholder: 'Country or code, e.g. Japan, USD', autocomplete: 'off' });
    const list = h('ul', { class: 'cur-list', role: 'listbox' });
    let results = [];
    const draw = () => {
      const favs = S.prefs.favs || [];
      results = searchCurrencies(input.value, favs, 5, hasRate);
      list.replaceChildren(...results.map(c => {
        const fav = favs.includes(c.code);
        return h('li', { class: c.code === value ? 'sel' : '' },
          h('button', { type: 'button', class: 'cur-opt', onclick: () => { close(); onChange(c.code); } },
            h('b', null, c.code), h('span', null, c.name),
            c.countries.length ? h('small', { class: 'muted' }, c.countries.slice(0, 2).join(', ')) : null),
          h('button', {
            type: 'button', class: `star ${fav ? 'on' : ''}`, title: fav ? 'Remove favourite' : 'Add favourite',
            onclick: () => {
              let f = [...favs];
              if (fav) f = f.filter(x => x !== c.code);
              else if (f.length >= 3) { toast('You can have up to 3 favourites. Remove one first.'); return; }
              else f.push(c.code);
              setPref('favs', f); draw();
            },
          }, fav ? '★' : '☆'));
      }));
      if (!results.length) list.append(h('li', { class: 'muted empty' }, 'No matching currency'));
    };
    input.addEventListener('input', draw);
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); if (results[0]) { close(); onChange(results[0].code); } }
      if (e.key === 'Escape') close();
    });
    pop = h('div', { class: 'cur-pop' }, input, list, h('p', { class: 'hint' }, '☆ Star up to 3 favourites. They appear first.'));
    wrap.append(pop);
    draw();
    input.focus();
    document.addEventListener('mousedown', outside, true);
  });
  return wrap;
}

// ====================================================================
// Spreadsheet table (sticky header + total row, 7 rows visible)
// ====================================================================
function sheetTable({ rows, entries, rowKey, cur, firstHead = 'Day', onRow = null, scrollEnd = true }) {
  const cols = categories(entries);
  const { m, missing } = tally(entries, rowKey, cur);
  const colTot = Object.fromEntries(cols.map(c => [c.key, 0]));
  let grand = 0;
  const cell = (v, cls = '') => h('td', { class: `${cls} ${v < 0 ? 'neg' : ''} ${v ? '' : 'zero'}` }, v ? fmt(v, cur) : '–');

  const span = cols.length + 2;
  const body = rows.flatMap(r => {
    const data = m.get(r.key) || {};
    let rowTot = 0;
    const tds = cols.map(c => { const v = data[c.key] || 0; rowTot += v; colTot[c.key] += v; return cell(v); });
    grand += rowTot;
    // Day rows open a dropdown of that day's transactions and their reasons.
    const rowEntries = onRow ? [] : entries.filter(e => rowKey(e) === r.key);
    const canOpen = rowEntries.length > 0;
    const key = `sheet|${r.key}`;
    const open = canOpen && expanded.has(key);
    const build = () => entryList(rowEntries, cur);
    const tr = h('tr', {
      class: [onRow || canOpen ? 'clickable' : '', r.current ? 'current' : '', open ? 'open' : ''].join(' '),
      onclick: onRow ? () => onRow(r) : canOpen ? ev => toggleDetail(ev.currentTarget, key, span, build) : null,
      title: canOpen ? 'Show transactions' : null,
    },
    h('th', { scope: 'row' }, r.label, onRow ? h('span', { class: 'go' }, ' ›') : canOpen ? h('span', { class: 'chev' }, ' ▾') : null), ...tds, cell(rowTot, 'tot'));
    return open ? [tr, detailRow(span, build())] : [tr];
  });

  const table = h('table', { class: 'sheet' },
    h('thead', null, h('tr', null, h('th', null, firstHead), ...cols.map(c => h('th', null, c.name)), h('th', { class: 'tot' }, 'Total'))),
    h('tbody', null, body.length ? body : h('tr', null, h('td', { colspan: cols.length + 2, class: 'empty' }, 'No days yet'))),
    h('tfoot', null, h('tr', null, h('th', null, 'Total'), ...cols.map(c => cell(colTot[c.key])), cell(grand, 'tot'))));
  const wrap = h('div', { class: 'sheet-wrap' }, table);
  if (scrollEnd) requestAnimationFrame(() => { wrap.scrollTop = wrap.scrollHeight; });
  return h('div', null, wrap,
    missing ? h('p', { class: 'hint warn' }, `${missing} entr${missing === 1 ? 'y' : 'ies'} can't be converted to ${cur} offline and aren't shown.`) : null);
}

// ---- Transaction dropdowns (each entry with its reason) ----
const expanded = new Set(); // which dropdowns are open, kept while the data refreshes
function entryTime(e) {
  const d = e.at?.toDate?.();
  return d ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', timeZone: tz() }) : '';
}
function entryList(list, cur, showCat = true) {
  if (!list.length) return h('p', { class: 'muted' }, 'No transactions.');
  const when = e => e.at?.toMillis?.() ?? e.addedOffline ?? e.addedAt ?? 0;
  return h('ul', { class: 'tx-list' }, [...list].sort((a, b) => when(a) - when(b)).map(e => {
    const v = e.cur ? amountIn(e, cur) : null;
    const shown = v != null ? fmt(v, cur) : fmt(e.origAmount ?? e.amount, e.origCur || e.cur);
    const orig = e.origCur && e.origCur !== cur && v != null ? `paid ${fmt(e.origAmount, e.origCur)}` : null;
    const meta = [showCat ? (e.catName || e.cat) : null, orig, e.byName ? `added by ${e.byName}` : null, entryTime(e) || null,
      e.editedByName ? `edited by ${e.editedByName}` : null].filter(Boolean);
    const canManage = e.id && e.cur && amAdmin() && !lowData();
    return h('li', null,
      h('div', { class: 'tx-main' },
        h('span', { class: 'tx-reason' }, e.reason || h('i', { class: 'muted' }, 'No reason given')),
        h('span', { class: `tx-amt ${(e.amount ?? e.origAmount) < 0 ? 'neg' : ''}` }, shown)),
      meta.length ? h('div', { class: 'tx-meta muted' }, meta.join(' · ')) : null,
      canManage ? h('div', { class: 'tx-actions' },
        h('button', { type: 'button', class: 'btn small', onclick: ev => { ev.stopPropagation(); editEntry(e); } }, '✎ Edit'),
        h('button', { type: 'button', class: 'btn small danger-outline', onclick: ev => { ev.stopPropagation(); deleteEntry(e); } }, '🗑 Delete')) : null);
  }));
}

// ---- Admin: edit or delete one transaction ----
async function deleteEntry(e) {
  const ok = await ask({
    title: 'Delete this transaction?',
    message: h('div', { class: 'stack tight' },
      h('p', null, h('b', null, e.reason || 'No reason given'), ` · ${e.catName || e.cat} · ${fmt(e.origAmount ?? e.amount, e.origCur || e.cur)} · ${fmtShort(e.day)}`),
      h('p', { class: 'muted' }, "This can't be undone.")),
    ok: 'Delete', danger: true,
  });
  if (!ok) return;
  try {
    await fb.deleteDoc(fb.doc(entriesCol(), e.id));
    S.histCache = {};
    toast('Transaction deleted', 'ok');
    renderView();
  } catch (err) { toast(errMsg(err), 'err'); }
}

function editEntry(e) {
  const origCur = e.origCur || e.cur;
  const origAmount = e.origAmount ?? e.amount;
  const rate = e.rate || (e.origAmount ? e.amount / e.origAmount : 1);
  const cats = [...categories([e]).map(c => ({ key: c.key, name: c.name }))];
  const amtInput = h('input', { type: 'text', inputmode: 'decimal', value: String(Math.abs(origAmount)), required: true, autocomplete: 'off' });
  const kind = h('select', null,
    h('option', { value: 'add', selected: origAmount >= 0 }, 'Spending (adds funds)'),
    h('option', { value: 'remove', selected: origAmount < 0 }, 'Removal (removes funds)'));
  const reasonIn = h('input', { type: 'text', maxlength: 80, value: e.reason || '', required: true, placeholder: 'Reason' });
  const catSel = h('select', null, cats.map(c => h('option', { value: c.key, selected: c.key === e.cat }, c.name)));
  const msg = h('p', { class: 'form-msg' });
  const saveBtn = h('button', { type: 'submit', class: 'btn primary' }, 'Save');
  const dlg = h('dialog', { class: 'dlg' },
    h('form', {
      onsubmit: async ev => {
        ev.preventDefault();
        const amt = parseAmount(amtInput.value);
        const reason = reasonIn.value.trim().slice(0, 80);
        if (!(amt > 0)) { msg.textContent = 'Enter an amount above 0.'; msg.className = 'form-msg err'; return; }
        if (!reason) { msg.textContent = 'Type a reason.'; msg.className = 'form-msg err'; return; }
        const sign = kind.value === 'remove' ? -1 : 1;
        const cat = catSel.value;
        const catName = cats.find(c => c.key === cat)?.name || cat;
        saveBtn.disabled = true;
        try {
          await fb.updateDoc(fb.doc(entriesCol(), e.id), {
            origAmount: sign * amt, amount: round(sign * amt * rate), reason, cat, catName,
            editedBy: S.user.uid, editedByName: myMember()?.username || '', editedAt: fb.serverTimestamp(),
          });
          S.histCache = {};
          dlg.close();
          toast('Transaction updated', 'ok');
          renderView();
        } catch (err) { msg.textContent = errMsg(err); msg.className = 'form-msg err'; saveBtn.disabled = false; }
      },
    },
    h('h3', null, 'Edit transaction'),
    h('p', { class: 'muted' }, `${fmtLong(e.day)}${e.byName ? ` · added by ${e.byName}` : ''}`),
    field(`Amount (${origCur})`, amtInput, origCur !== e.cur ? `Converted to ${e.cur} at the original rate.` : null),
    field('Type', kind),
    field('Reason', reasonIn),
    field('Category', catSel),
    msg,
    h('div', { class: 'row end' },
      h('button', { type: 'button', class: 'btn ghost', onclick: () => dlg.close() }, 'Cancel'),
      saveBtn)));
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  amtInput.focus();
  amtInput.select();
}
const detailRow = (colspan, content) => h('tr', { class: 'tx-row' }, h('td', { colspan }, h('div', { class: 'tx-wrap' }, content)));
function toggleDetail(tr, key, colspan, build) {
  const next = tr.nextElementSibling;
  if (next?.classList.contains('tx-row')) { next.remove(); expanded.delete(key); tr.classList.remove('open'); return; }
  expanded.add(key);
  tr.classList.add('open');
  tr.after(detailRow(colspan, build()));
}

const dayRows = (from, to) => dayRange(from, to).map(k => ({ key: k, label: fmtDay(k), current: k === today() }));

// ====================================================================
// Auth screens
// ====================================================================
function field(label, input, hint = null) {
  return h('label', { class: 'field' }, h('span', null, label), input, hint ? h('small', { class: 'muted' }, hint) : null);
}

function renderAuth(view = S.authView) {
  S.shell = false;
  S.authView = view;
  const msg = h('p', { class: S.authMsg ? 'form-msg err' : 'form-msg' }, S.authMsg);
  S.authMsg = '';
  const fail = e => { msg.textContent = errMsg(e); msg.className = 'form-msg err'; };
  const submit = text => h('button', { type: 'submit', class: 'btn primary block' }, text);
  const busy = async (form, fn) => {
    const b = form.querySelector('button[type=submit]');
    const t = b.textContent;
    b.disabled = true; b.textContent = 'Please wait…';
    try { await fn(); } catch (e) { fail(e); } finally { b.disabled = false; b.textContent = t; }
  };

  let form;
  if (view === 'login') {
    const u = h('input', { autocomplete: 'username', required: true, autocapitalize: 'off' });
    const p = h('input', { type: 'password', autocomplete: 'current-password', required: true });
    form = h('form', { onsubmit: e => { e.preventDefault(); busy(form, () => doLogin(u.value, p.value)); } },
      field('Username', u), field('Password', p), submit('Log in'), msg,
      h('button', { type: 'button', class: 'link', onclick: () => renderAuth('reset') }, 'Forgot password?'));
  } else if (view === 'signup') {
    const u = h('input', { autocomplete: 'username', required: true, maxlength: 20, autocapitalize: 'off' });
    const p = h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: 6 });
    const p2 = h('input', { type: 'password', autocomplete: 'new-password', required: true });
    const c = h('input', { autocapitalize: 'characters', maxlength: 12, style: 'text-transform:uppercase' });
    form = h('form', { onsubmit: e => { e.preventDefault(); busy(form, () => doSignup(u.value, p.value, p2.value, c.value)); } },
      field('Username', u, 'Letters, numbers, - or _. This becomes your spending category.'),
      field('Password', p, 'At least 6 characters.'),
      field('Confirm password', p2),
      field('Group code', c, 'From your group admin. Setting up a new group? Leave this blank, then use Settings → Admin → Set up code.'),
      submit('Create account'), msg);
  } else {
    const u = h('input', { autocomplete: 'username', required: true, autocapitalize: 'off' });
    const c = h('input', { required: true, autocapitalize: 'characters', maxlength: 6, style: 'text-transform:uppercase' });
    const p = h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: 6 });
    const p2 = h('input', { type: 'password', autocomplete: 'new-password', required: true });
    form = h('form', { onsubmit: e => { e.preventDefault(); busy(form, () => doReset(u.value, c.value, p.value, p2.value)); } },
      h('p', { class: 'muted' }, 'Ask a group admin for a reset code (Settings → Admin → Members → Reset).'),
      field('Username', u), field('Reset code', c), field('New password', p), field('Confirm new password', p2),
      submit('Set new password'), msg,
      h('button', { type: 'button', class: 'link', onclick: () => renderAuth('login') }, '‹ Back to log in'));
  }

  app.replaceChildren(h('div', { class: 'auth' },
    h('div', { class: 'card auth-card' },
      h('div', { class: 'auth-brand' }, h('span', { class: 'logo' }, '¥'), h('h1', null, 'Family Budget')),
      view === 'reset' ? h('h2', null, 'Reset password') :
        h('div', { class: 'seg wide' },
          h('button', { type: 'button', class: view === 'login' ? 'on' : '', onclick: () => renderAuth('login') }, 'Log in'),
          h('button', { type: 'button', class: view === 'signup' ? 'on' : '', onclick: () => renderAuth('signup') }, 'Sign up')),
      form)));
  form.querySelector('input')?.focus();
}

async function lookupName(name) {
  const lower = name.trim().toLowerCase();
  if (!lower) throw new Error('Enter your username.');
  const snap = await fb.getDoc(fb.doc(db, 'usernames', lower));
  return { lower, snap };
}

async function doLogin(name, pw) {
  const { snap } = await lookupName(name);
  if (!snap.exists()) throw new Error('No account with that username.');
  await fb.signInWithEmailAndPassword(auth, snap.data().email, pw);
}

async function doSignup(name, pw, pw2, code) {
  name = name.trim();
  code = code.trim().toUpperCase();
  if (!NAME_RE.test(name)) throw new Error('Usernames can only use letters, numbers, - and _ (max 20).');
  const lower = name.toLowerCase();
  if (RESERVED.includes(lower)) throw new Error(`"${name}" is reserved. Pick another username.`);
  if (pw.length < 6) throw new Error('Password must be at least 6 characters.');
  if (pw !== pw2) throw new Error("Passwords don't match.");
  let gid = null;
  if (code) {
    if (!CODE_RE.test(code)) throw new Error('Group codes are 4–12 letters or numbers.');
    const c = await fb.getDoc(fb.doc(db, 'codes', code));
    if (!c.exists()) throw new Error('No group has that code. Check it with your admin.');
    gid = c.data().groupId;
  }
  const { snap } = await lookupName(lower);
  if (snap.exists()) throw new Error('That username is taken.');

  const email = `${lower}@${EMAIL_DOMAIN}`;
  const cred = await fb.createUserWithEmailAndPassword(auth, email, pw);
  try {
    const uid = cred.user.uid;
    const batch = fb.writeBatch(db);
    batch.set(fb.doc(db, 'usernames', lower), { uid, email, groupId: gid });
    batch.set(fb.doc(db, 'users', uid), { username: name, usernameLower: lower, groupId: gid, photo: null, createdAt: fb.serverTimestamp() });
    if (gid) {
      batch.set(fb.doc(db, 'groups', gid, 'members', uid), {
        username: name, usernameLower: lower, admin: false, family: false, photo: null, joinCode: code, joinedAt: fb.serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (e) {
    S.authView = 'signup';
    S.authMsg = errMsg(e);
    await fb.deleteUser(cred.user).catch(() => fb.signOut(auth));
    throw e;
  }
}

async function doReset(name, code, pw, pw2) {
  code = code.trim().toUpperCase();
  if (pw.length < 6) throw new Error('Password must be at least 6 characters.');
  if (pw !== pw2) throw new Error("Passwords don't match.");
  const { lower, snap } = await lookupName(name);
  if (!snap.exists() || !snap.data().groupId) throw new Error('No account in a group with that username.');
  const gid = snap.data().groupId;
  const r = await fb.getDoc(fb.doc(db, 'groups', gid, 'resets', `${lower}_${code}`));
  if (!r.exists()) throw new Error("That reset code isn't valid. Ask your admin for a new one.");
  const rd = r.data();

  const email = `${lower}.${Date.now().toString(36)}@${EMAIL_DOMAIN}`;
  const cred = await fb.createUserWithEmailAndPassword(auth, email, pw);
  try {
    const uid = cred.user.uid;
    const batch = fb.writeBatch(db);
    batch.set(fb.doc(db, 'groups', gid, 'members', uid), {
      username: rd.username, usernameLower: lower, admin: rd.admin, family: rd.family, photo: null,
      resetCode: code, joinedAt: rd.joinedAt || fb.serverTimestamp(),
    });
    batch.set(fb.doc(db, 'users', uid), { username: rd.username, usernameLower: lower, groupId: gid, photo: null, createdAt: fb.serverTimestamp() });
    batch.set(fb.doc(db, 'usernames', lower), { uid, email, groupId: gid });
    batch.delete(fb.doc(db, 'groups', gid, 'members', rd.uid));
    batch.delete(r.ref);
    await batch.commit();
    toast('Password changed. Welcome back!', 'ok');
  } catch (e) {
    S.authView = 'reset';
    S.authMsg = errMsg(e);
    await fb.deleteUser(cred.user).catch(() => fb.signOut(auth));
    throw e;
  }
}

// ====================================================================
// Session & live data
// ====================================================================
function sub(key, unsub) { S.unsubs[key]?.(); S.unsubs[key] = unsub; }
function unsubAll(prefix = '') {
  for (const k of Object.keys(S.unsubs)) if (k.startsWith(prefix)) { S.unsubs[k](); delete S.unsubs[k]; }
}

function renderLoading(text, withLogout = false) {
  S.shell = false;
  app.replaceChildren(h('div', { class: 'loading' }, h('div', { class: 'spinner' }), h('p', null, text),
    withLogout ? h('button', { class: 'btn ghost', onclick: () => fb.signOut(auth) }, 'Log out') : null));
}

function startSession(user) {
  S.user = user;
  let local = {};
  try { local = JSON.parse(localStorage.getItem(prefsKey()) || '{}'); } catch { /* ignore */ }
  S.prefs = mergePrefs(local);
  S.prefsFromDoc = false;
  applyDisplay();
  if (lowData() && loadCache()?.profile) { startLowDataSession(); return; }
  if (lowData()) setPref('lowData', false); // nothing cached yet: must load once online
  fb.enableNetwork(db).catch(() => {});
  S.rates = cachedRates();
  loadRates().then(r => { if (r) { S.rates = r; onData(); } });
  renderLoading('Loading your account…');
  subscribeProfile();
}

function subscribeProfile() {
  const user = S.user;
  S.profile = null;
  const stuck = setTimeout(() => { if (S.user === user && !S.profile) renderLoading('Still loading… check your internet connection.', true); }, 8000);

  sub('profile', fb.onSnapshot(fb.doc(db, 'users', user.uid), snap => {
    if (!snap.exists()) return;
    clearTimeout(stuck);
    const prevGid = S.profile ? S.profile.groupId : undefined;
    S.profile = snap.data();
    saveCache();
    if (!S.prefsFromDoc) {
      S.prefsFromDoc = true;
      const remote = S.profile.prefs;
      // Low data mode is per device, so it never comes from the account.
      if (remote && (remote.updatedAt || 0) > (S.prefs.updatedAt || 0)) { S.prefs = mergePrefs(remote, { lowData: S.prefs.lowData }); applyDisplay(); }
    }
    if (S.profile.groupId !== prevGid || !S.shell) attachGroup(S.profile.groupId || null);
    else updateChrome();
  }, e => renderLoading(errMsg(e), true)));
}

function endSession() {
  unsubAll();
  Object.assign(S, {
    user: null, profile: null, gid: null, group: null, members: [], holidays: [], yearEntries: [], holEntries: [],
    loaded: {}, year: null, holId: null, addDraft: '', addReason: '', hist: { q: '', year: null, sel: null, month: null }, histCache: {},
  });
}

function attachGroup(gid) {
  unsubAll('g:');
  Object.assign(S, { gid, group: null, members: [], holidays: [], yearEntries: [], holEntries: [], loaded: {}, year: null, holId: null, histCache: {} });
  renderShell();
  if (!gid) { renderView(); return; }
  const gref = fb.doc(db, 'groups', gid);
  const onErr = e => { console.error(e); toast(errMsg(e), 'err'); };
  sub('g:group', fb.onSnapshot(gref, snap => {
    S.group = snap.exists() ? { id: snap.id, ...snap.data() } : null;
    S.loaded.group = true;
    saveCache();
    ensureEntryListeners();
    onData();
  }, onErr));
  sub('g:members', fb.onSnapshot(fb.collection(gref, 'members'), snap => {
    const t = m => m.joinedAt?.toMillis?.() ?? Number.MAX_SAFE_INTEGER;
    S.members = snap.docs.map(d => ({ uid: d.id, ...d.data() })).sort((a, b) => t(a) - t(b));
    S.loaded.members = true;
    saveCache();
    onData();
  }, onErr));
  sub('g:holidays', fb.onSnapshot(fb.collection(gref, 'holidays'), snap => {
    S.holidays = snap.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (a.start < b.start ? 1 : -1));
    onData();
  }, onErr));
}

const entriesCol = () => fb.collection(db, 'groups', S.gid, 'entries');
const mapDocs = snap => snap.docs.map(d => ({ id: d.id, ...d.data() }));

function ensureEntryListeners() {
  if (!S.group || lowData()) return;
  const y = thisYear();
  if (S.year !== y) {
    S.year = y; S.loaded.year = false;
    sub('g:year', fb.onSnapshot(fb.query(entriesCol(), fb.where('year', '==', y)), snap => {
      S.yearEntries = mapDocs(snap); S.loaded.year = true; onData();
    }, e => toast(errMsg(e), 'err')));
  }
  const hid = activeHoliday()?.id || null;
  if (S.holId !== hid) {
    S.holId = hid; S.holEntries = []; S.loaded.hol = !hid;
    if (hid) {
      sub('g:holEntries', fb.onSnapshot(fb.query(entriesCol(), fb.where('holidayId', '==', hid)), snap => {
        S.holEntries = mapDocs(snap); S.loaded.hol = true; onData();
      }, e => toast(errMsg(e), 'err')));
    } else if (S.unsubs['g:holEntries']) { S.unsubs['g:holEntries'](); delete S.unsubs['g:holEntries']; }
  }
}

// ====================================================================
// Low data mode: nothing is sent or received. Spending is kept on this
// device ("pending") until the Sync button is pressed or the mode is off.
// ====================================================================
const cacheKey = () => `budget.cache.${S.user.uid}`;
const pendingKey = () => `budget.pending.${S.user.uid}`;

// Remember the group details needed to work without a connection.
let cacheTimer;
function saveCache() {
  if (!S.user || !S.profile) return;
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => {
    const { prefs, ...profile } = S.profile;
    const group = S.group && {
      id: S.group.id, code: S.group.code, mainCurrency: S.group.mainCurrency, timezone: S.group.timezone,
      activeHoliday: S.group.activeHoliday || null, years: S.group.years || [],
    };
    const members = S.members.map(({ joinedAt, ...m }) => m);
    try { localStorage.setItem(cacheKey(), JSON.stringify({ profile, group, members, savedAt: Date.now() })); } catch { /* storage full */ }
  }, 300);
}
function loadCache() {
  try { return JSON.parse(localStorage.getItem(cacheKey()) || 'null'); } catch { return null; }
}

function loadPending() {
  try { return JSON.parse(localStorage.getItem(pendingKey()) || '[]'); } catch { return []; }
}
function savePending(list) { localStorage.setItem(pendingKey(), JSON.stringify(list)); }

const withTimeout = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);

function startLowDataSession() {
  const c = loadCache();
  fb.disableNetwork(db).catch(() => {});
  S.rates = cachedRates();
  S.profile = c.profile;
  S.gid = c.profile.groupId || null;
  S.group = c.group;
  S.members = c.members || [];
  S.loaded = { group: true, members: true };
  if (!LOW_DATA_TABS.includes(S.tab)) S.tab = 'home';
  renderShell();
  renderView();
}

let switching = false;
async function setLowData(on) {
  if (switching || on === lowData()) return;
  switching = true;
  updateChrome();
  try {
    if (on) {
      if (!S.profile) { toast('Wait until your account has loaded, then try again.', 'err'); return; }
      saveCache();
      setPref('lowData', true);
      unsubAll(); // stop all live updates
      S.year = null; S.holId = null;
      await fb.disableNetwork(db).catch(() => {});
      S.rates = cachedRates();
      if (!LOW_DATA_TABS.includes(S.tab)) S.tab = 'home';
      history.replaceState(null, '', `#${S.tab}`);
      toast('Low data mode on. Nothing is sent until you sync.', 'ok');
      renderShell();
      renderView();
    } else {
      setPref('lowData', false);
      await fb.enableNetwork(db).catch(() => {});
      renderLoading('Syncing…');
      try {
        const r = await syncPending({ stayLow: false });
        toast(r.synced ? `Low data mode off. Synced ${r.synced} entr${r.synced === 1 ? 'y' : 'ies'}.` : 'Low data mode off', 'ok');
      } catch (e) {
        toast(`Couldn't sync yet: ${errMsg(e)} Your entries are still saved on this device.`, 'err');
      }
      fb.updateDoc(fb.doc(db, 'users', S.user.uid), { prefs: S.prefs }).catch(() => {});
      loadRates().then(r => { if (r) { S.rates = r; onData(); } });
      subscribeProfile(); // first snapshot re-attaches the group and live data
    }
  } finally {
    switching = false;
    updateChrome();
  }
}

// Send pending entries to the database. With stayLow, the connection is
// opened just for this and closed again afterwards.
async function syncPending({ stayLow }) {
  const mine = loadPending().filter(p => p.gid === S.gid);
  if (!mine.length || !S.gid) return { synced: 0, skipped: 0 };
  await fb.enableNetwork(db).catch(() => {});
  try {
    const gsnap = await withTimeout(fb.getDoc(fb.doc(db, 'groups', S.gid)), 20000, "Couldn't reach the server.");
    const g = { id: gsnap.id, ...gsnap.data() };
    const main = g.mainCurrency;

    // Skip any that already reached the server (e.g. an earlier sync whose reply was lost).
    const exists = await Promise.all(mine.map(p => fb.getDoc(fb.doc(entriesCol(), p.id)).then(s => s.exists()).catch(() => false)));
    const done = new Set(mine.filter((p, i) => exists[i]).map(p => p.id));

    if (mine.some(p => !done.has(p.id) && p.origCur !== main && !(p.rate && p.rateBase === main))) {
      const r = await loadRates();
      if (r) S.rates = r;
    }
    const me = S.members.find(m => m.uid === S.user.uid);
    const ready = [];
    let skipped = 0;
    for (const p of mine) {
      if (done.has(p.id)) continue;
      const rate = p.origCur === main ? 1 : (p.rate && p.rateBase === main ? p.rate : convert(1, p.origCur, main, S.rates?.rates));
      if (rate == null) { skipped++; continue; }
      ready.push({ p, rate });
    }
    for (let i = 0; i < ready.length; i += 400) {
      const chunk = ready.slice(i, i + 400);
      const batch = fb.writeBatch(db);
      for (const { p, rate } of chunk) {
        batch.set(fb.doc(entriesCol(), p.id), {
          cat: p.cat, catName: p.catName, amount: round(p.origAmount * rate), cur: main, origAmount: p.origAmount, origCur: p.origCur, rate, reason: p.reason || '',
          day: p.day, month: p.day.slice(0, 7), year: Number(p.day.slice(0, 4)), holidayId: p.holidayId || null,
          by: S.user.uid, byName: me?.username || S.profile?.username || '', at: fb.serverTimestamp(), addedOffline: p.addedAt,
        });
      }
      const years = [...new Set(chunk.map(({ p }) => Number(p.day.slice(0, 4))))].filter(y => !(g.years || []).includes(y));
      if (years.length) batch.update(fb.doc(db, 'groups', S.gid), { years: fb.arrayUnion(...years) });
      await withTimeout(batch.commit(), 30000, "Couldn't reach the server.");
      chunk.forEach(({ p }) => done.add(p.id));
    }
    savePending(loadPending().filter(p => !done.has(p.id)));
    localStorage.setItem(`budget.lastSync.${S.user.uid}`, String(Date.now()));

    if (stayLow) {
      // Refresh the saved group details (permissions, holiday, currency) while connected.
      const msnap = await withTimeout(fb.getDocs(fb.collection(db, 'groups', S.gid, 'members')), 20000, 'timeout').catch(() => null);
      S.group = g;
      if (msnap) S.members = msnap.docs.map(d => ({ uid: d.id, ...d.data() }))
        .sort((a, b) => (a.joinedAt?.toMillis?.() ?? 0) - (b.joinedAt?.toMillis?.() ?? 0));
      saveCache();
    }
    return { synced: ready.length, skipped };
  } finally {
    if (stayLow && lowData()) await fb.disableNetwork(db).catch(() => {});
  }
}

function addPending({ cat, catName, origAmount, origCur, reason }) {
  const main = mainCur();
  const rate = origCur === main ? 1 : convert(1, origCur, main, S.rates?.rates);
  const day = today();
  const hol = S.prefs.mode === 'holiday' ? activeHoliday() : null;
  const list = loadPending();
  list.push({
    id: fb.doc(entriesCol()).id, gid: S.gid, cat, catName, origAmount, origCur, reason: reason || '',
    rate: rate ?? null, rateBase: rate != null ? main : null,
    day, holidayId: hol?.id || null, holidayName: hol?.name || null, addedAt: Date.now(),
  });
  savePending(list);
}

function pendingSummary(list) {
  const byCur = {};
  for (const p of list) byCur[p.origCur] = (byCur[p.origCur] || 0) + p.origAmount;
  const main = mainCur();
  let total = 0, ok = true;
  for (const [c, v] of Object.entries(byCur)) {
    const x = convert(v, c, main, S.rates?.rates);
    if (x == null) ok = false; else total += x;
  }
  return { byCur, total: ok ? total : null, main };
}

function viewHomeLow() {
  const t = today();
  const head = h('div', { class: 'page-head' }, h('h2', null, 'Today'), h('p', { class: 'muted' }, fmtLong(t), ' · ', h('span', { class: 'pill' }, modeLabel())));
  const list = loadPending().filter(p => p.gid === S.gid);
  const last = Number(localStorage.getItem(`budget.lastSync.${S.user.uid}`) || 0);
  const lastTxt = last ? `Last synced ${new Date(last).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : 'Not synced from this device yet';

  const syncBtn = h('button', {
    class: 'btn primary xl block', disabled: !list.length,
    onclick: async () => {
      syncBtn.disabled = true; syncBtn.textContent = 'Syncing…';
      try {
        const r = await syncPending({ stayLow: true });
        toast(`Synced ${r.synced} entr${r.synced === 1 ? 'y' : 'ies'}${r.skipped ? ` (${r.skipped} need an exchange rate; try again later)` : ''}`, 'ok');
      } catch (e) { toast(`Sync failed: ${errMsg(e)} Nothing was lost.`, 'err'); }
      renderView();
    },
  }, '⟳ Sync now');

  let card;
  if (!list.length) {
    card = h('section', { class: 'card empty-state' }, h('div', { class: 'big-ico' }, '✅'),
      h('h3', null, 'Everything is synced'), h('p', { class: 'muted' }, lastTxt));
  } else {
    const s = pendingSummary(list);
    const remove = id => { savePending(loadPending().filter(p => p.id !== id)); renderView(); };
    card = h('section', { class: 'card stack' },
      h('div', { class: 'unsynced' },
        h('span', { class: 'muted' }, 'Not synced yet'),
        h('div', { class: 'unsynced-amt' }, Object.entries(s.byCur).map(([c, v]) => h('div', null, fmt(v, c)))),
        Object.keys(s.byCur).length > 1 || !s.byCur[s.main] ? h('div', { class: 'muted' }, s.total != null ? `≈ ${fmt(s.total, s.main)} in total` : `Converted to ${s.main} when you sync`) : null,
        h('small', { class: 'muted' }, `${list.length} entr${list.length === 1 ? 'y' : 'ies'} saved on this device · ${lastTxt}`)),
      h('details', { class: 'pending-list' }, h('summary', null, 'Show entries'),
        h('ul', null, [...list].reverse().map(p => h('li', null,
          h('span', null, h('b', null, p.reason || p.catName), h('small', { class: 'muted block' }, `${p.reason ? `${p.catName} · ` : ''}${fmtDay(p.day)}${p.holidayName ? ` · ${p.holidayName}` : ''}`)),
          h('span', { class: p.origAmount < 0 ? 'neg' : '' }, fmt(p.origAmount, p.origCur)),
          h('button', { class: 'btn small ghost', title: 'Delete this entry', onclick: async () => { if (await ask({ title: 'Delete this entry?', message: `${p.catName}: ${fmt(p.origAmount, p.origCur)}. It hasn't been synced, so it will be gone for good.`, ok: 'Delete', danger: true })) remove(p.id); } }, '✕'))))),
      syncBtn,
      h('p', { class: 'hint center' }, 'Syncing uses a little data, then low data mode carries on.'));
  }
  return [head, card,
    h('button', { class: `btn ${list.length ? '' : 'primary'} xl block ${S.prefs.mode === 'holiday' ? 'holiday' : ''}`, style: 'margin-top:1rem', onclick: () => go('add') },
      S.prefs.mode === 'holiday' ? '+ Add holiday spending' : '+ Add spending')];
}

// Re-render when data changes, unless the user is typing or a picker is open.
function isBusy() {
  const a = document.activeElement;
  const view = $('#view');
  if ($('.cur-pop') || $('dialog[open]')) return true;
  if (view && a && view.contains(a) && ['INPUT', 'SELECT', 'TEXTAREA'].includes(a.tagName)) return true;
  if (view && [...view.querySelectorAll('input[type=password]')].some(i => i.value)) return true;
  return false;
}
function onData() {
  if (!S.shell) return;
  updateChrome();
  if (isBusy()) { S.pending = true; return; }
  renderView();
}
function flushPending() { if (S.pending && !isBusy()) { S.pending = false; renderView(); } }
document.addEventListener('focusout', () => setTimeout(flushPending, 200));

// Day rollover (midnight in the group's timezone)
setInterval(() => {
  if (!S.group) return;
  const t = today();
  if (S.lastDay && t !== S.lastDay) { ensureEntryListeners(); onData(); }
  S.lastDay = t;
}, 30000);

// ====================================================================
// App shell
// ====================================================================
function renderShell() {
  S.shell = true;
  const modeBtn = (mode, text) => h('button', { type: 'button', 'data-mode': mode, onclick: () => { setPref('mode', mode); updateChrome(); renderView(); } }, text);
  app.replaceChildren(
    h('header', { class: 'topbar' },
      h('div', { class: 'brand' }, h('span', { class: 'logo' }, '¥'), h('span', { class: 'brand-text' }, 'Family Budget')),
      h('div', { class: 'seg mode', id: 'modeToggle', role: 'group', 'aria-label': 'Tracking mode' },
        modeBtn('yearly', 'Yearly'), modeBtn('holiday', 'Holiday')),
      h('button', { type: 'button', class: 'lowdata-btn', id: 'lowBtn', title: 'Low data mode', onclick: () => setLowData(!lowData()) },
        h('span', { class: 'ico', 'aria-hidden': 'true' }), h('span', { class: 'lbl' }, 'Low data')),
      h('button', { class: 'avatar-btn', id: 'avatarBtn', title: 'Settings', onclick: () => go('settings') })),
    h('div', { class: 'lowdata-bar' }, '📴 Low data mode: nothing is sent or received until you sync.'),
    h('nav', { class: 'tabs', id: 'tabs' },
      TABS.map(t => h('button', { type: 'button', 'data-tab': t.id, onclick: () => go(t.id) },
        h('span', { class: 'ico', 'aria-hidden': 'true' }, t.icon), h('span', { class: 'lbl' }, t.label)))),
    h('main', { id: 'view' }));
  const fromHash = location.hash.slice(1);
  if (TABS.some(t => t.id === fromHash)) S.tab = fromHash;
  if (lowData() && !LOW_DATA_TABS.includes(S.tab)) S.tab = 'home';
  updateChrome();
}

function updateChrome() {
  if (!S.shell) return;
  for (const b of document.querySelectorAll('#modeToggle button')) {
    b.classList.toggle('on', b.dataset.mode === S.prefs.mode);
    if (b.dataset.mode === 'holiday') b.classList.toggle('live', !!activeHoliday());
  }
  document.body.classList.toggle('holiday-mode', S.prefs.mode === 'holiday');
  const low = lowData();
  document.body.classList.toggle('low-data', low);
  const lb = $('#lowBtn');
  if (lb) {
    lb.classList.toggle('on', low);
    lb.disabled = switching;
    lb.setAttribute('aria-pressed', String(low));
    lb.querySelector('.ico').textContent = low ? '📴' : '📶';
  }
  for (const b of document.querySelectorAll('#tabs button')) {
    b.classList.toggle('on', b.dataset.tab === S.tab);
    b.hidden = low && !LOW_DATA_TABS.includes(b.dataset.tab);
  }
  const me = myMember();
  const name = S.profile?.username || '?';
  $('#avatarBtn')?.replaceChildren(avatar(name, me?.photo || S.profile?.photo));
}

function go(tab) {
  if (lowData() && !LOW_DATA_TABS.includes(tab)) tab = 'home';
  S.tab = tab;
  if (location.hash.slice(1) !== tab) history.replaceState(null, '', `#${tab}`);
  S.pending = false;
  updateChrome();
  renderView();
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', () => {
  const t = location.hash.slice(1);
  if (S.shell && TABS.some(x => x.id === t) && t !== S.tab) go(t);
});

function renderView() {
  const view = $('#view');
  if (!view) return;
  if (lowData() && !LOW_DATA_TABS.includes(S.tab)) S.tab = 'home';
  let content;
  if (S.tab === 'settings') content = viewSettings();
  else if (lowData() && !S.gid) content = h('section', { class: 'card' }, h('h3', null, 'Not in a group'), h('p', { class: 'muted' }, 'Turn off low data mode to join or set up a group.'));
  else if (lowData() && (!S.group || !myMember())) content = viewNotMember();
  else if (lowData() && S.tab === 'home') content = viewHomeLow();
  else if (!S.gid) content = viewNoGroup();
  else if (!S.loaded.group || !S.loaded.members) content = h('div', { class: 'loading inline' }, h('div', { class: 'spinner' }));
  else if (!S.group || !myMember()) content = viewNotMember();
  else content = { home: viewHome, sheet: viewSheet, history: viewHistory, add: viewAdd }[S.tab]();
  view.replaceChildren(...[content].flat(Infinity).filter(Boolean));
}

// ====================================================================
// No group yet
// ====================================================================
function joinForm() {
  const c = h('input', { placeholder: 'e.g. TANAKA25', maxlength: 12, autocapitalize: 'characters', style: 'text-transform:uppercase' });
  const form = h('form', {
    class: 'row', onsubmit: async e => {
      e.preventDefault();
      const b = form.querySelector('button'); b.disabled = true;
      try { await joinGroup(c.value); toast('Joined the group!', 'ok'); } catch (err) { toast(errMsg(err), 'err'); } finally { b.disabled = false; }
    },
  }, c, h('button', { class: 'btn primary', type: 'submit' }, 'Join'));
  return form;
}

function viewNoGroup() {
  return h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, h('h2', null, `Welcome, ${S.profile?.username || ''}!`), h('p', { class: 'muted' }, "You're not in a group yet.")),
    h('section', { class: 'card' }, h('h3', null, 'Join a group'), h('p', { class: 'muted' }, 'Enter the code your admin gave you.'), joinForm()),
    h('section', { class: 'card' }, h('h3', null, 'Start a new group'),
      h('p', { class: 'muted' }, "You'll be the admin. Choose a code to share with your family."),
      h('button', { class: 'btn', onclick: () => { setPref('open', { ...S.prefs.open, admin: true }); go('settings'); } }, 'Set up code in Settings')));
}

function viewNotMember() {
  return h('section', { class: 'card' }, h('h3', null, 'No access to this group'),
    h('p', { class: 'muted' }, 'You may have been removed, or your password was reset on another device. Log out and back in.'),
    h('button', { class: 'btn', onclick: () => fb.signOut(auth) }, 'Log out'));
}

async function joinGroup(code) {
  code = code.trim().toUpperCase();
  if (!CODE_RE.test(code)) throw new Error('Group codes are 4–12 letters or numbers.');
  const c = await fb.getDoc(fb.doc(db, 'codes', code));
  if (!c.exists()) throw new Error('No group has that code.');
  const gid = c.data().groupId;
  const p = S.profile;
  const batch = fb.writeBatch(db);
  batch.set(fb.doc(db, 'groups', gid, 'members', S.user.uid), {
    username: p.username, usernameLower: p.usernameLower, admin: false, family: false, photo: p.photo || null, joinCode: code, joinedAt: fb.serverTimestamp(),
  });
  batch.update(fb.doc(db, 'users', S.user.uid), { groupId: gid });
  batch.update(fb.doc(db, 'usernames', p.usernameLower), { groupId: gid });
  await batch.commit();
}

// ====================================================================
// Holiday helpers
// ====================================================================
function modeLabel() {
  if (S.prefs.mode === 'holiday') return activeHoliday() ? `Holiday · ${activeHoliday().name}` : 'Holiday · none running';
  return `Yearly · ${thisYear()}`;
}

function holidayButton() {
  if (!amAdmin()) return null;
  const hol = activeHoliday();
  return hol
    ? h('button', { class: 'btn danger-outline', onclick: endHoliday }, '■ End holiday')
    : h('button', { class: 'btn holiday', onclick: startHoliday }, '▶ Start holiday');
}

function noHolidayCard() {
  return h('section', { class: 'card empty-state' },
    h('div', { class: 'big-ico' }, '🏖️'),
    h('h3', null, 'No holiday is running'),
    h('p', { class: 'muted' }, amAdmin() ? 'Start one to track holiday spending separately. It still counts towards the yearly totals.' : 'An admin can start holiday mode. Until then, spending is tracked under Yearly.'),
    h('div', { class: 'row center' }, holidayButton(),
      h('button', { class: 'btn ghost', onclick: () => { setPref('mode', 'yearly'); updateChrome(); renderView(); } }, 'Switch to Yearly')));
}

async function startHoliday() {
  const name = await ask({ title: 'Start holiday mode', message: 'Give this holiday a name. Spending added in Holiday mode is tracked separately and also counts in the yearly totals.', input: { value: `Holiday ${fmtShort(today())}`, maxlength: 40 }, ok: 'Start' });
  if (!name) return;
  try {
    const ref = fb.doc(fb.collection(db, 'groups', S.gid, 'holidays'));
    const start = today();
    const batch = fb.writeBatch(db);
    batch.set(ref, { name, start, end: null, by: S.user.uid });
    batch.update(fb.doc(db, 'groups', S.gid), { activeHoliday: { id: ref.id, name, start } });
    await batch.commit();
    setPref('mode', 'holiday');
    toast(`Holiday "${name}" started`, 'ok');
  } catch (e) { toast(errMsg(e), 'err'); }
}

async function endHoliday() {
  const hol = activeHoliday();
  if (!hol) return;
  const ok = await ask({ title: `End "${hol.name}"?`, message: 'It moves to History. Spending added afterwards counts as yearly only.', ok: 'End holiday', danger: true });
  if (!ok) return;
  try {
    const batch = fb.writeBatch(db);
    batch.update(fb.doc(db, 'groups', S.gid, 'holidays', hol.id), { end: today() });
    batch.update(fb.doc(db, 'groups', S.gid), { activeHoliday: null });
    await batch.commit();
    setPref('mode', 'yearly');
    toast('Holiday ended. It\'s now in History.', 'ok');
  } catch (e) { toast(errMsg(e), 'err'); }
}

// ====================================================================
// Tab 1: Home
// ====================================================================
function viewHome() {
  const t = today();
  const cur = displayCur();
  const holidayMode = S.prefs.mode === 'holiday';
  const head = h('div', { class: 'page-head' }, h('h2', null, 'Today'), h('p', { class: 'muted' }, fmtLong(t), ' · ', h('span', { class: 'pill' }, modeLabel())));
  if (holidayMode && !activeHoliday()) return [head, noHolidayCard()];
  if (!(holidayMode ? S.loaded.hol : S.loaded.year)) return [head, h('div', { class: 'loading inline' }, h('div', { class: 'spinner' }))];

  const entries = (holidayMode ? S.holEntries : S.yearEntries).filter(e => e.day === t);
  const cols = categories(entries);
  const { m } = tally(entries, () => 'today', cur);
  const data = m.get('today') || {};
  let total = 0;
  const me = myMember();
  const rows = cols.flatMap(c => {
    const v = data[c.key] || 0; total += v;
    const mem = S.members.find(x => x.usernameLower === c.key);
    const mine = c.key === me.usernameLower;
    const catEntries = entries.filter(e => e.cat === c.key);
    const key = `home|${c.key}|${t}`;
    const open = catEntries.length > 0 && expanded.has(key);
    const build = () => entryList(catEntries, cur, false);
    const tr = h('tr', {
      class: [mine ? 'mine' : '', catEntries.length ? 'clickable' : '', open ? 'open' : ''].join(' '),
      onclick: catEntries.length ? ev => toggleDetail(ev.currentTarget, key, 2, build) : null,
      title: catEntries.length ? 'Show transactions' : null,
    },
    h('th', { scope: 'row' }, h('span', { class: 'cat' },
      c.key === 'family' ? h('span', { class: 'avatar fam' }, '👪') : avatar(c.name, mem?.photo, 'sm'),
      c.name, mine ? h('small', { class: 'muted' }, ' (you)') : null,
      catEntries.length ? h('span', { class: 'chev' }, ' ▾') : null)),
    h('td', { class: `${v < 0 ? 'neg' : ''} ${v ? '' : 'zero'}` }, v ? fmt(v, cur) : '–'));
    return open ? [tr, detailRow(2, build())] : [tr];
  });

  return [
    head,
    h('div', { class: 'sheet-wrap home' },
      h('table', { class: 'sheet' },
        h('thead', null, h('tr', null, h('th', null, 'Category'), h('th', null, 'Spent today'))),
        h('tbody', null, rows),
        h('tfoot', null, h('tr', null, h('th', null, 'Total'), h('td', { class: 'tot' }, fmt(total, cur)))))),
    h('button', { class: `btn primary xl block ${holidayMode ? 'holiday' : ''}`, onclick: () => go('add') }, holidayMode ? '+ Add holiday spending' : '+ Add spending'),
    h('p', { class: 'hint center' }, `Shown in ${cur}. Change the currency on the Spreadsheet tab.`),
  ];
}

// ====================================================================
// Tab 2: Spreadsheet
// ====================================================================
function displayCurPicker() {
  return currencyPicker({ value: displayCur(), label: 'Show in', onChange: c => { setPref('displayCur', c); renderView(); } });
}

function viewSheet() {
  const t = today();
  const cur = displayCur();
  const holidayMode = S.prefs.mode === 'holiday';

  if (holidayMode) {
    const hol = activeHoliday();
    const head = h('div', { class: 'page-head row between wrap' },
      h('div', null, h('h2', null, hol ? hol.name : 'Holiday'), h('p', { class: 'muted' }, hol ? `Since ${fmtShort(hol.start)} · daily and overall` : 'No holiday running')),
      h('div', { class: 'row wrap' }, displayCurPicker(), holidayButton()));
    if (!hol) return [head, noHolidayCard()];
    if (!S.loaded.hol) return [head, h('div', { class: 'loading inline' }, h('div', { class: 'spinner' }))];
    return [head, sheetTable({ rows: dayRows(hol.start, t), entries: S.holEntries, rowKey: e => e.day, cur })];
  }

  const year = thisYear();
  const curMonth = t.slice(0, 7);
  let month = S.prefs.sheetMonth;
  if (!month || !month.startsWith(String(year)) || month > curMonth) month = curMonth;
  const months = monthsOfYear(year, Number(curMonth.slice(5)));
  const idx = months.indexOf(month);
  const setMonth = m => { setPref('sheetMonth', m); renderView(); };
  const sel = h('select', { class: 'month-select', onchange: e => setMonth(e.target.value), 'aria-label': 'Month' },
    months.map(m => h('option', { value: m, selected: m === month }, monthName(m))));
  const head = h('div', { class: 'page-head row between wrap' },
    h('div', null, h('h2', null, fmtMonth(month)), h('p', { class: 'muted' }, `Yearly ${year} · daily and overall for the month`)),
    h('div', { class: 'row wrap' },
      h('div', { class: 'row tight' },
        h('button', { class: 'btn icon', disabled: idx <= 0, onclick: () => setMonth(months[idx - 1]), 'aria-label': 'Previous month' }, '‹'),
        sel,
        h('button', { class: 'btn icon', disabled: idx >= months.length - 1, onclick: () => setMonth(months[idx + 1]), 'aria-label': 'Next month' }, '›')),
      displayCurPicker(), holidayButton()));
  if (!S.loaded.year) return [head, h('div', { class: 'loading inline' }, h('div', { class: 'spinner' }))];
  const entries = S.yearEntries.filter(e => e.month === month);
  return [head, sheetTable({ rows: dayRows(`${month}-01`, minKey(monthEnd(month), t)), entries, rowKey: e => e.day, cur })];
}

// ====================================================================
// Tab 3: History
// ====================================================================
function cachedEntries(key, field, value) {
  const c = S.histCache[key];
  if (c?.data) return c;
  if (!c) {
    S.histCache[key] = { loading: true };
    fb.getDocs(fb.query(entriesCol(), fb.where(field, '==', value)))
      .then(snap => { S.histCache[key] = { data: mapDocs(snap) }; renderView(); })
      .catch(e => { S.histCache[key] = { error: errMsg(e) }; renderView(); });
  }
  return S.histCache[key];
}
function yearEntries(y) {
  if (y === S.year) return S.loaded.year ? { data: S.yearEntries } : { loading: true };
  return cachedEntries(`y${y}`, 'year', y);
}
function holidayEntries(id) {
  if (id === S.holId) return S.loaded.hol ? { data: S.holEntries } : { loading: true };
  return cachedEntries(`h${id}`, 'holidayId', id);
}

function historyYears() {
  const set = new Set([thisYear(), ...(S.group?.years || [])]);
  for (const hd of S.holidays) { set.add(Number(hd.start.slice(0, 4))); if (hd.end) set.add(Number(hd.end.slice(0, 4))); }
  return [...set].sort((a, b) => b - a);
}
const holidaysIn = y => S.holidays.filter(hd => hd.start.slice(0, 4) === String(y) || (hd.end || today()).slice(0, 4) === String(y));

function viewHistory() {
  if (S.hist.sel) return viewHistorySheet();
  const results = h('div', { class: 'stack' });
  const input = h('input', { type: 'search', inputmode: 'numeric', placeholder: 'Search by year, e.g. 2025', value: S.hist.q, class: 'search', maxlength: 4 });

  const draw = () => {
    const q = S.hist.q.trim();
    const years = historyYears().filter(y => String(y).startsWith(q));
    const chips = h('div', { class: 'chips' }, years.map(y =>
      h('button', { class: `chip ${S.hist.year === y ? 'on' : ''}`, onclick: () => { S.hist.year = y; draw(); } }, String(y))));
    const parts = [chips];
    if (!years.length && /^\d{4}$/.test(q)) parts.push(h('p', { class: 'muted' }, `No records for ${q}.`));
    const y = S.hist.year;
    if (y) {
      const hols = holidaysIn(y);
      parts.push(h('h3', { class: 'section-title' }, String(y)),
        h('button', { class: 'card link-card', onclick: () => { S.hist.sel = { type: 'year', year: y }; S.hist.month = null; renderView(); } },
          h('span', { class: 'big-ico' }, '📅'),
          h('span', null, h('b', null, `Yearly record ${y}`), h('small', { class: 'muted' }, y === thisYear() ? 'Current year · in progress' : 'Whole year · by month')),
          h('span', { class: 'go' }, '›')),
        hols.length ? hols.map(hd => h('button', { class: 'card link-card holiday', onclick: () => { S.hist.sel = { type: 'holiday', id: hd.id }; renderView(); } },
          h('span', { class: 'big-ico' }, '🏖️'),
          h('span', null, h('b', null, hd.name), h('small', { class: 'muted' }, `${fmtShort(hd.start)} – ${hd.end ? fmtShort(hd.end) : 'now (running)'}`)),
          h('span', { class: 'go' }, '›')))
          : h('p', { class: 'muted' }, `No holidays in ${y}.`));
    }
    results.replaceChildren(...parts.flat(Infinity).filter(Boolean));
  };
  input.addEventListener('input', () => {
    S.hist.q = input.value.replace(/\D/g, '');
    if (/^\d{4}$/.test(S.hist.q)) S.hist.year = Number(S.hist.q);
    draw();
  });
  draw();
  return [h('div', { class: 'page-head' }, h('h2', null, 'History'), h('p', { class: 'muted' }, 'Past years and holidays.')), input, results];
}

function viewHistorySheet() {
  const sel = S.hist.sel;
  const cur = displayCur();
  const back = h('button', { class: 'btn ghost', onclick: () => { S.hist.sel = null; renderView(); } }, '‹ Back');
  const status = r => (r.error ? h('p', { class: 'form-msg err' }, r.error) : h('div', { class: 'loading inline' }, h('div', { class: 'spinner' })));

  if (sel.type === 'holiday') {
    const hd = S.holidays.find(x => x.id === sel.id);
    if (!hd) return [back, h('p', { class: 'muted' }, 'Holiday not found.')];
    const r = holidayEntries(hd.id);
    const head = h('div', { class: 'page-head row between wrap' },
      h('div', null, back, h('h2', null, hd.name), h('p', { class: 'muted' }, `${fmtShort(hd.start)} – ${hd.end ? fmtShort(hd.end) : 'now'} · holiday`)),
      h('div', { class: 'row wrap' }, displayCurPicker(),
        amAdmin() ? h('button', { class: 'btn danger-outline', onclick: () => deleteHoliday(hd) }, '🗑 Delete holiday') : null));
    if (!r.data) return [head, status(r)];
    return [head, sheetTable({ rows: dayRows(hd.start, hd.end || today()), entries: r.data, rowKey: e => e.day, cur, scrollEnd: !hd.end })];
  }

  const y = sel.year;
  const isNow = y === thisYear();
  const upTo = isNow ? Number(today().slice(5, 7)) : 12;
  const months = monthsOfYear(y, upTo);
  const view = S.prefs.histYearView;
  const r = yearEntries(y);
  const toggle = h('div', { class: 'seg' },
    h('button', { class: view === 'year' ? 'on' : '', onclick: () => { setPref('histYearView', 'year'); renderView(); } }, 'Whole year'),
    h('button', { class: view === 'month' ? 'on' : '', onclick: () => { setPref('histYearView', 'month'); renderView(); } }, 'Month'));
  let month = S.hist.month && months.includes(S.hist.month) ? S.hist.month : months[months.length - 1];
  const monthSel = h('select', { class: 'month-select', onchange: e => { S.hist.month = e.target.value; renderView(); }, 'aria-label': 'Month' },
    months.map(m => h('option', { value: m, selected: m === month }, monthName(m))));
  const head = h('div', { class: 'page-head row between wrap' },
    h('div', null, back, h('h2', null, `${y}`), h('p', { class: 'muted' }, view === 'year' ? 'Whole year · tap a month to open it' : `${fmtMonth(month)} · daily`)),
    h('div', { class: 'row wrap' }, toggle, view === 'month' ? monthSel : null, displayCurPicker()));
  if (!r.data) return [head, status(r)];

  if (view === 'year') {
    return [head, sheetTable({
      rows: months.map(m => ({ key: m, label: monthName(m), current: isNow && m === today().slice(0, 7) })),
      entries: r.data, rowKey: e => e.month, cur, firstHead: 'Month', scrollEnd: false,
      onRow: row => { S.hist.month = row.key; setPref('histYearView', 'month'); renderView(); },
    })];
  }
  const entries = r.data.filter(e => e.month === month);
  const end = isNow ? minKey(monthEnd(month), today()) : monthEnd(month);
  return [head, sheetTable({ rows: dayRows(`${month}-01`, end), entries, rowKey: e => e.day, cur, scrollEnd: isNow })];
}

// Admin: delete a holiday and all spending recorded under it.
async function deleteHoliday(hd) {
  let list;
  try {
    const snap = await fb.getDocs(fb.query(entriesCol(), fb.where('holidayId', '==', hd.id)));
    list = mapDocs(snap);
  } catch (e) { toast(errMsg(e), 'err'); return; }
  const cur = mainCur();
  const total = list.reduce((s, e) => s + (amountIn(e, cur) || 0), 0);
  const isActive = activeHoliday()?.id === hd.id;
  const ok = await ask({
    title: `Delete "${hd.name}"?`,
    message: h('div', { class: 'stack tight' },
      h('p', null, list.length
        ? `This deletes the holiday and its ${list.length} entr${list.length === 1 ? 'y' : 'ies'} (${fmt(total, cur)}). They will also be removed from the yearly totals.`
        : 'This holiday has no spending. Only the holiday itself will be deleted.'),
      isActive ? h('p', null, 'It is running now, so holiday mode will end.') : null,
      h('p', { class: 'muted' }, "This can't be undone.")),
    ok: 'Delete holiday', danger: true,
  });
  if (!ok) return;
  try {
    for (let i = 0; i < list.length; i += 400) {
      const batch = fb.writeBatch(db);
      list.slice(i, i + 400).forEach(e => batch.delete(fb.doc(entriesCol(), e.id)));
      await batch.commit();
    }
    const batch = fb.writeBatch(db);
    batch.delete(fb.doc(db, 'groups', S.gid, 'holidays', hd.id));
    if (isActive) batch.update(fb.doc(db, 'groups', S.gid), { activeHoliday: null });
    await batch.commit();
    S.histCache = {};
    S.hist.sel = null;
    if (isActive && S.prefs.mode === 'holiday') setPref('mode', 'yearly');
    toast(`Deleted "${hd.name}"`, 'ok');
    renderView();
  } catch (e) { toast(errMsg(e), 'err'); }
}

// ====================================================================
// Tab 4: Add
// ====================================================================
function allowedCats() {
  const me = myMember();
  if (me.admin) return [...S.members.map(m => ({ key: m.usernameLower, name: m.username })), { key: 'family', name: 'Family' }];
  const out = [{ key: me.usernameLower, name: me.username }];
  if (me.family) out.push({ key: 'family', name: 'Family' });
  return out;
}

function viewAdd() {
  const holidayMode = S.prefs.mode === 'holiday';
  const hol = activeHoliday();
  const me = myMember();
  const head = h('div', { class: 'page-head' }, h('h2', null, 'Add spending'), h('p', { class: 'muted' }, 'Adding to ', h('span', { class: 'pill' }, modeLabel())));
  if (holidayMode && !hol) return [head, noHolidayCard()];

  const cats = allowedCats();
  const cat = cats.some(c => c.key === S.prefs.addCat) ? S.prefs.addCat : me.usernameLower;
  const action = me.admin ? S.prefs.addAction : 'add';
  const main = mainCur();
  let cur = S.prefs.addCur && hasRate(S.prefs.addCur) ? S.prefs.addCur : main;

  const preview = h('p', { class: 'preview muted' });
  const updatePreview = () => {
    const amt = parseAmount(S.addDraft);
    const low = lowData() ? ' Saved on this device until you sync.' : '';
    if (!S.addDraft) { preview.textContent = (cur === main ? '' : `Will be converted to ${main} at today's rate.`) + low; return; }
    if (!(amt > 0)) { preview.textContent = 'Enter a number, e.g. 1200 or 12.50'; return; }
    if (cur === main) { preview.textContent = low.trim(); return; }
    const c = convert(amt, cur, main, S.rates?.rates);
    if (c == null) preview.textContent = lowData() ? `Will be converted to ${main} when you sync.` : `No exchange rate for ${cur} right now.`;
    else preview.textContent = `≈ ${fmt(c, main)} (saved in ${main})${low}`;
  };

  const amount = h('input', {
    class: 'amount-input', type: 'text', inputmode: 'decimal', placeholder: '0', value: S.addDraft, 'aria-label': 'Amount', autocomplete: 'off',
    oninput: e => { S.addDraft = e.target.value; updatePreview(); },
  });
  // Reason (required). Suggestions come from your recent reasons.
  const recent = [...new Set(S.yearEntries.filter(e => e.by === S.user.uid && e.reason)
    .sort((a, b) => (b.at?.toMillis?.() ?? 0) - (a.at?.toMillis?.() ?? 0)).map(e => e.reason))].slice(0, 8);
  const reasonIn = h('input', {
    type: 'text', maxlength: 80, required: true, list: 'reasonSuggestions', autocomplete: 'off',
    placeholder: 'e.g. Lunch, train tickets, souvenirs', value: S.addReason,
    oninput: e => { S.addReason = e.target.value; },
  });
  const reasonField = field('Reason', h('div', null, reasonIn,
    h('datalist', { id: 'reasonSuggestions' }, recent.map(r => h('option', { value: r })))));
  const symbol = h('span', { class: 'amount-cur' }, cur);
  const picker = currencyPicker({ value: cur, label: 'Currency', onChange: c => { setPref('addCur', c); renderView(); } });

  const catSelect = cats.length > 1
    ? field('Category', h('select', { onchange: e => setPref('addCat', e.target.value) }, cats.map(c => h('option', { value: c.key, selected: c.key === cat }, c.name))))
    : h('p', { class: 'muted center' }, 'Category: ', h('b', null, cats[0].name));
  const actionSel = me.admin
    ? h('div', { class: 'seg wide' },
      h('button', { type: 'button', class: action === 'add' ? 'on' : '', onclick: () => { setPref('addAction', 'add'); renderView(); } }, '+ Add funds'),
      h('button', { type: 'button', class: action === 'remove' ? 'on danger' : '', onclick: () => { setPref('addAction', 'remove'); renderView(); } }, '− Remove funds'))
    : null;

  const submitBtn = h('button', { type: 'submit', class: `btn xl ${action === 'remove' ? 'danger' : 'primary'} ${holidayMode && action !== 'remove' ? 'holiday' : ''}` }, action === 'remove' ? 'Remove' : 'Add');
  const form = h('form', {
    class: 'card add-card stack',
    onsubmit: e => {
      e.preventDefault();
      const chosenCat = form.querySelector('select')?.value || cat;
      submitAdd(submitBtn, { cat: chosenCat, cur, action });
    },
  },
    actionSel,
    h('div', { class: 'amount-box' }, symbol, amount),
    preview,
    h('div', { class: 'row center' }, picker),
    reasonField,
    catSelect,
    h('div', { class: 'row end' },
      h('button', { type: 'button', class: 'btn ghost xl', onclick: () => { S.addDraft = ''; S.addReason = ''; go('home'); } }, 'Cancel'),
      submitBtn));
  updatePreview();
  requestAnimationFrame(() => { if (!isBusy() && window.matchMedia('(hover:hover)').matches) amount.focus(); });
  return [head, form];
}

async function submitAdd(btn, { cat, cur, action }) {
  const amt = parseAmount(S.addDraft);
  if (!(amt > 0)) { toast('Enter an amount above 0.', 'err'); return; }
  const reason = (S.addReason || '').trim().slice(0, 80);
  if (!reason) { toast('Type a reason for this spending.', 'err'); return; }
  const holidayMode = S.prefs.mode === 'holiday';
  const hol = holidayMode ? activeHoliday() : null;
  if (holidayMode && !hol) { toast('No holiday is running.', 'err'); return; }
  const sign0 = action === 'remove' ? -1 : 1;
  const catName0 = cat === 'family' ? 'Family' : (S.members.find(m => m.usernameLower === cat)?.username || cat);
  if (lowData()) {
    addPending({ cat, catName: catName0, origAmount: sign0 * amt, origCur: cur, reason });
    S.addDraft = '';
    S.addReason = '';
    toast(`Saved ${fmt(amt, cur)} for ${catName0} on this device (not synced yet)`, 'ok');
    go('home');
    return;
  }
  const main = mainCur();
  let rate = 1;
  if (cur !== main) {
    if (!S.rates) S.rates = await loadRates(true);
    const r = convert(1, cur, main, S.rates?.rates);
    if (r == null) { toast(`No exchange rate for ${cur} right now. Try again when online.`, 'err'); return; }
    rate = r;
  }
  const sign = action === 'remove' ? -1 : 1;
  const day = today();
  const year = Number(day.slice(0, 4));
  const catName = cat === 'family' ? 'Family' : (S.members.find(m => m.usernameLower === cat)?.username || cat);
  btn.disabled = true;
  try {
    const batch = fb.writeBatch(db);
    batch.set(fb.doc(entriesCol()), {
      cat, catName, amount: round(sign * amt * rate), cur: main, origAmount: sign * amt, origCur: cur, rate, reason,
      day, month: day.slice(0, 7), year, holidayId: hol?.id || null,
      by: S.user.uid, byName: myMember()?.username || '', at: fb.serverTimestamp(),
    });
    if (!(S.group.years || []).includes(year)) batch.update(fb.doc(db, 'groups', S.gid), { years: fb.arrayUnion(year) });
    await batch.commit();
    S.addDraft = '';
    S.addReason = '';
    toast(`${sign < 0 ? 'Removed' : 'Added'} ${fmt(amt, cur)} ${sign < 0 ? 'from' : 'to'} ${catName}`, 'ok');
    go('home');
  } catch (e) {
    toast(errMsg(e), 'err');
    btn.disabled = false;
  }
}

// ====================================================================
// Tab 5: Settings
// ====================================================================
function section(id, title, ...content) {
  return h('details', {
    class: 'card settings-sec', open: !!S.prefs.open[id],
    ontoggle: e => { if (S.prefs.open[id] !== e.target.open) setPref('open', { ...S.prefs.open, [id]: e.target.open }); },
  }, h('summary', null, title), h('div', { class: 'sec-body stack' }, ...content));
}

function seg(options, value, onPick) {
  return h('div', { class: 'seg' }, options.map(([v, label]) =>
    h('button', { type: 'button', class: v === value ? 'on' : '', onclick: () => onPick(v) }, label)));
}

function viewSettings() {
  const me = myMember();
  const parts = [h('div', { class: 'page-head' }, h('h2', null, 'Settings'))];
  parts.push(section('profile', '👤 Profile', ...profileSection(me)));
  parts.push(section('display', '🎨 Display', ...displaySection()));
  if (!S.gid || me?.admin) {
    parts.push(section('admin', '🛡️ Admin', ...(lowData()
      ? [h('p', { class: 'muted' }, 'Admin settings need a connection. Turn off low data mode (📴 in the top bar) to use them.')]
      : adminSection(me))));
  }
  return parts;
}

function profileSection(me) {
  const p = S.profile || {};
  const photo = me?.photo || p.photo;
  const file = h('input', { type: 'file', accept: 'image/*', hidden: true, onchange: e => e.target.files[0] && setPhoto(e.target.files[0]) });
  const out = [
    h('div', { class: 'row' }, avatar(p.username || '?', photo, 'lg'),
      h('div', { class: 'stack tight' },
        h('b', { class: 'name' }, p.username),
        h('span', { class: 'muted' }, me ? [me.admin ? 'Admin' : 'Member', me.family ? ' · Family access' : ''] : 'Not in a group'),
        h('div', { class: 'row tight' },
          h('button', { class: 'btn small', onclick: () => file.click() }, 'Change photo'),
          photo ? h('button', { class: 'btn small ghost', onclick: () => setPhoto(null) }, 'Remove') : null, file))),
  ];
  if (S.group?.code) out.push(h('p', null, 'Group code: ', h('code', { class: 'code' }, S.group.code), h('small', { class: 'muted' }, ' (share this to invite people)')));
  if (lowData()) {
    out[0].querySelectorAll('button').forEach(b => { b.disabled = true; });
    const n = loadPending().length;
    out.push(h('p', { class: 'muted' }, 'Changing your photo or password needs a connection. Turn off low data mode to do that.'),
      n ? h('p', { class: 'hint warn' }, `You have ${n} unsynced entr${n === 1 ? 'y' : 'ies'}. They stay saved on this device if you log out.`) : null,
      h('hr'), h('button', { class: 'btn danger-outline', onclick: () => fb.signOut(auth) }, 'Log out'));
    return out;
  }
  if (!S.gid) out.push(h('h4', null, 'Join a group'), joinForm());

  const cur = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const nw = h('input', { type: 'password', autocomplete: 'new-password', required: true, minlength: 6 });
  const nw2 = h('input', { type: 'password', autocomplete: 'new-password', required: true });
  const pwForm = h('form', {
    class: 'stack', onsubmit: async e => {
      e.preventDefault();
      if (nw.value.length < 6) return toast('New password must be at least 6 characters.', 'err');
      if (nw.value !== nw2.value) return toast("New passwords don't match.", 'err');
      const b = pwForm.querySelector('button'); b.disabled = true;
      try {
        await fb.reauthenticateWithCredential(S.user, fb.EmailAuthProvider.credential(S.user.email, cur.value));
        await fb.updatePassword(S.user, nw.value);
        pwForm.reset();
        toast('Password changed', 'ok');
      } catch (err) { toast(err.code === 'auth/invalid-credential' ? 'Current password is wrong.' : errMsg(err), 'err'); }
      finally { b.disabled = false; }
    },
  }, h('h4', null, 'Change password'), field('Current password', cur), field('New password', nw), field('Confirm new password', nw2),
  h('div', null, h('button', { class: 'btn', type: 'submit' }, 'Change password')));
  out.push(pwForm, h('hr'), h('button', { class: 'btn danger-outline', onclick: () => fb.signOut(auth) }, 'Log out'));
  return out;
}

function resizeImage(file, size = 128) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const s = Math.min(img.width, img.height);
      c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => reject(new Error("Couldn't read that image."));
    img.src = URL.createObjectURL(file);
  });
}

async function setPhoto(file) {
  try {
    const photo = file ? await resizeImage(file) : null;
    const batch = fb.writeBatch(db);
    batch.update(fb.doc(db, 'users', S.user.uid), { photo });
    if (myMember()) batch.update(fb.doc(db, 'groups', S.gid, 'members', S.user.uid), { photo });
    await batch.commit();
    toast(file ? 'Photo updated' : 'Photo removed', 'ok');
    renderView();
  } catch (e) { toast(errMsg(e), 'err'); }
}

function displaySection() {
  const p = S.prefs;
  return [
    h('div', { class: 'setting' }, h('span', null, 'Theme'), seg([['light', '☀️ Light'], ['dark', '🌙 Dark']], p.theme, v => { setPref('theme', v); renderView(); })),
    h('div', { class: 'setting' }, h('span', null, 'Font size'), seg([['s', 'S'], ['m', 'M'], ['l', 'L'], ['xl', 'XL']], p.fontSize, v => { setPref('fontSize', v); renderView(); })),
    h('label', { class: 'setting' }, h('span', null, 'Bold text'),
      h('span', { class: 'switch' }, h('input', { type: 'checkbox', checked: p.bold, onchange: e => { setPref('bold', e.target.checked); } }), h('span', { class: 'slider' }))),
  ];
}

function timezoneSelect(value, onChange) {
  const zones = Intl.supportedValuesOf ? Intl.supportedValuesOf('timeZone') : [BROWSER_TZ];
  if (!zones.includes(value)) zones.unshift(value);
  return h('select', { onchange: e => onChange(e.target.value) }, zones.map(z => h('option', { value: z, selected: z === value }, z.replace(/_/g, ' '))));
}

function adminSection(me) {
  if (!S.gid) return setupCodeSection();
  if (!S.group) return [h('div', { class: 'spinner' })];
  const g = S.group;
  const hol = activeHoliday();
  const update = async (data, msg) => {
    try { await fb.updateDoc(fb.doc(db, 'groups', S.gid), data); toast(msg, 'ok'); } catch (e) { toast(errMsg(e), 'err'); }
  };
  return [
    h('div', { class: 'setting' }, h('span', null, 'Group code'),
      h('div', { class: 'row tight' }, h('code', { class: 'code' }, g.code), h('button', { class: 'btn small', onclick: changeCode }, 'Change'))),
    h('div', { class: 'setting' }, h('span', null, 'Main currency', h('small', { class: 'muted block' }, 'Spending is saved in this currency.')),
      currencyPicker({ value: mainCur(), onChange: c => update({ mainCurrency: c }, `Main currency set to ${c}`) })),
    h('div', { class: 'setting' }, h('span', null, 'Timezone', h('small', { class: 'muted block' }, 'Days roll over at 12 am here.')),
      timezoneSelect(g.timezone || BROWSER_TZ, z => update({ timezone: z }, `Timezone set to ${z}`))),
    h('div', { class: 'setting' }, h('span', null, 'Holiday mode', h('small', { class: 'muted block' }, hol ? `Running: ${hol.name} (since ${fmtShort(hol.start)})` : 'Not running')), holidayButton()),
    resetSpendingControl(),
    h('h4', null, 'Members & permissions'),
    h('div', { class: 'table-scroll' }, h('table', { class: 'members' },
      h('thead', null, h('tr', null, h('th', null, 'Member'), h('th', null, 'Family access'), h('th', null, 'Admin'), h('th', null, 'Password'))),
      h('tbody', null, S.members.map(m => {
        const self = m.uid === me.uid;
        const sw = (key, disabled) => h('label', { class: 'switch' },
          h('input', { type: 'checkbox', checked: !!m[key], disabled, onchange: e => updateMember(m, { [key]: e.target.checked }, e.target) }),
          h('span', { class: 'slider' }));
        return h('tr', null,
          h('td', null, h('span', { class: 'cat' }, avatar(m.username, m.photo, 'sm'), m.username, self ? h('small', { class: 'muted' }, ' (you)') : null)),
          h('td', null, sw('family', false)),
          h('td', null, sw('admin', self)),
          h('td', null, self ? h('small', { class: 'muted' }, 'Profile ↑') : h('button', { class: 'btn small', onclick: () => makeResetCode(m) }, 'Reset')));
      })))),
    h('p', { class: 'hint' }, 'Family access lets a member add to the Family category. Admins can add or remove funds in any category, start/end holidays and change these settings.'),
  ];
}

// Admin: delete all spending for today or this month (optionally one category).
let resetPeriod = 'day';
let resetCat = 'all';
function resetSpendingControl() {
  const cats = categories(S.yearEntries);
  return h('div', { class: 'setting' },
    h('span', null, 'Reset spending', h('small', { class: 'muted block' }, 'Deletes the entries. This can\'t be undone.')),
    h('div', { class: 'row tight wrap' },
      h('select', { 'aria-label': 'Period', style: 'width:auto', onchange: e => { resetPeriod = e.target.value; } },
        h('option', { value: 'day', selected: resetPeriod === 'day' }, 'Today'),
        h('option', { value: 'month', selected: resetPeriod === 'month' }, 'This month')),
      h('select', { 'aria-label': 'Category', style: 'width:auto', onchange: e => { resetCat = e.target.value; } },
        h('option', { value: 'all', selected: resetCat === 'all' }, 'All categories'),
        cats.map(c => h('option', { value: c.key, selected: resetCat === c.key }, c.name))),
      h('button', { class: 'btn danger-outline', onclick: resetSpending }, 'Reset…')));
}

async function resetSpending() {
  if (!S.loaded.year) return toast('Still loading spending. Try again in a moment.', 'err');
  const t = today();
  const inPeriod = resetPeriod === 'day' ? e => e.day === t : e => e.month === t.slice(0, 7);
  const list = S.yearEntries.filter(e => inPeriod(e) && (resetCat === 'all' || e.cat === resetCat));
  const periodTxt = resetPeriod === 'day' ? `today (${fmtShort(t)})` : `this month (${fmtMonth(t.slice(0, 7))})`;
  const catTxt = resetCat === 'all' ? 'all categories' : (categories(S.yearEntries).find(c => c.key === resetCat)?.name || resetCat);
  if (!list.length) return toast(`No spending to reset for ${catTxt} ${periodTxt}.`);
  const cur = mainCur();
  const total = list.reduce((s, e) => s + (amountIn(e, cur) || 0), 0);
  const ok = await ask({
    title: 'Reset spending?',
    message: h('div', { class: 'stack tight' },
      h('p', null, `This deletes ${list.length} entr${list.length === 1 ? 'y' : 'ies'} (${fmt(total, cur)}) for `, h('b', null, catTxt), ` ${periodTxt}, including any holiday spending in that time.`),
      h('p', { class: 'muted' }, "This can't be undone.")),
    ok: `Delete ${list.length} entr${list.length === 1 ? 'y' : 'ies'}`, danger: true,
  });
  if (!ok) return;
  try {
    for (let i = 0; i < list.length; i += 400) {
      const batch = fb.writeBatch(db);
      list.slice(i, i + 400).forEach(e => batch.delete(fb.doc(entriesCol(), e.id)));
      await batch.commit();
    }
    S.histCache = {};
    toast(`Reset ${catTxt} ${periodTxt}`, 'ok');
  } catch (e) { toast(errMsg(e), 'err'); }
}

async function updateMember(m, data, input) {
  try {
    await fb.updateDoc(fb.doc(db, 'groups', S.gid, 'members', m.uid), data);
    toast(`Updated ${m.username}`, 'ok');
  } catch (e) {
    input.checked = !input.checked;
    toast(errMsg(e), 'err');
  }
}

async function makeResetCode(m) {
  const ok = await ask({ title: `Reset ${m.username}'s password?`, message: 'You\'ll get a one-time code to give them. They enter it on the login screen under "Forgot password?" and choose a new password. Their spending and permissions stay the same.', ok: 'Create code' });
  if (!ok) return;
  try {
    const code = randomCode(6);
    const col = fb.collection(db, 'groups', S.gid, 'resets');
    const old = await fb.getDocs(fb.query(col, fb.where('usernameLower', '==', m.usernameLower)));
    const batch = fb.writeBatch(db);
    old.forEach(d => batch.delete(d.ref));
    batch.set(fb.doc(col, `${m.usernameLower}_${code}`), {
      usernameLower: m.usernameLower, username: m.username, uid: m.uid, admin: !!m.admin, family: !!m.family,
      joinedAt: m.joinedAt || null, by: S.user.uid, at: fb.serverTimestamp(),
    });
    await batch.commit();
    await ask({
      title: 'Reset code', cancel: null, ok: 'Done',
      message: h('div', null, h('p', null, `Give this code to ${m.username}:`), h('p', { class: 'big-code' }, code),
        h('p', { class: 'muted' }, 'It works once. Making a new code cancels this one.')),
    });
  } catch (e) { toast(errMsg(e), 'err'); }
}

async function changeCode() {
  const old = S.group.code;
  const v = await ask({ title: 'Change group code', message: 'People who already joined stay in the group. New members will need the new code.', input: { value: randomCode(6), maxlength: 12 }, ok: 'Save code' });
  if (!v) return;
  const code = v.toUpperCase();
  if (!CODE_RE.test(code)) return toast('Codes are 4–12 letters or numbers.', 'err');
  if (code === old) return;
  try {
    if ((await fb.getDoc(fb.doc(db, 'codes', code))).exists()) return toast('That code is taken. Try another.', 'err');
    const batch = fb.writeBatch(db);
    batch.update(fb.doc(db, 'groups', S.gid), { code });
    batch.set(fb.doc(db, 'codes', code), { groupId: S.gid });
    batch.delete(fb.doc(db, 'codes', old));
    await batch.commit();
    toast(`Group code is now ${code}`, 'ok');
  } catch (e) { toast(errMsg(e), 'err'); }
}

let setupCur = 'USD';
let setupTz = BROWSER_TZ;
function setupCodeSection() {
  const code = h('input', { value: randomCode(6), maxlength: 12, autocapitalize: 'characters', style: 'text-transform:uppercase' });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Set up code');
  const form = h('form', {
    class: 'stack', onsubmit: async e => {
      e.preventDefault();
      btn.disabled = true;
      try { await setupGroup(code.value, setupCur, setupTz); toast("Group created. You're the admin!", 'ok'); }
      catch (err) { toast(errMsg(err), 'err'); btn.disabled = false; }
    },
  },
  h('p', { class: 'muted' }, 'Create a new group. Share the code so others can join when they sign up.'),
  field('Group code', h('div', { class: 'row tight' }, code, h('button', { type: 'button', class: 'btn small', onclick: () => { code.value = randomCode(6); } }, 'Random'))),
  h('div', { class: 'setting' }, h('span', null, 'Main currency'), currencyPicker({ value: setupCur, onChange: c => { setupCur = c; renderView(); } })),
  h('div', { class: 'setting' }, h('span', null, 'Timezone'), timezoneSelect(setupTz, z => { setupTz = z; })),
  h('div', null, btn));
  return [form];
}

async function setupGroup(code, currency, timezone) {
  code = code.trim().toUpperCase();
  if (!CODE_RE.test(code)) throw new Error('Codes are 4–12 letters or numbers.');
  if ((await fb.getDoc(fb.doc(db, 'codes', code))).exists()) throw new Error('That code is taken. Try another.');
  const p = S.profile;
  const uid = S.user.uid;
  const gref = fb.doc(fb.collection(db, 'groups'));
  const batch = fb.writeBatch(db);
  batch.set(gref, { owner: uid, code, mainCurrency: currency, timezone, activeHoliday: null, years: [], createdAt: fb.serverTimestamp() });
  batch.set(fb.doc(gref, 'members', uid), { username: p.username, usernameLower: p.usernameLower, admin: true, family: true, photo: p.photo || null, joinedAt: fb.serverTimestamp() });
  batch.set(fb.doc(db, 'codes', code), { groupId: gref.id });
  batch.update(fb.doc(db, 'users', uid), { groupId: gref.id });
  batch.update(fb.doc(db, 'usernames', p.usernameLower), { groupId: gref.id });
  await batch.commit();
  setPref('displayCur', null);
  setPref('addCur', null);
}

// ====================================================================
// Boot
// ====================================================================
fb.onAuthStateChanged(auth, user => {
  if (user) {
    if (S.user?.uid !== user.uid) { endSession(); startSession(user); }
  } else {
    endSession();
    S.prefs = mergePrefs(); // back to defaults on the login screen
    fb.enableNetwork(db).catch(() => {}); // logging in needs the connection
    renderAuth();
  }
});
