'use strict';
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} }
};
let me = null, products = [], tab = 'dashboard', cart = new Map(), search = '', installEvent = null, stopCamera = null, snoozed = '', recRange = null, offlineScope = '', offlineUnlocked = false, lastCreditAlert = 0, creditAlarmTimer = null, mailAlarmTimer = null, lastMailAlert = '', autoRefreshing = false, lastHealthCheck = 0;
let pendingScan = new URLSearchParams(location.search).get('p');
const publicProductCode = new URLSearchParams(location.search).get('product');
const money = c => esc(Docs.fmt(me.shop, c));
const boss = () => me.user.role === 'boss';
const lead = () => me.user.role !== 'worker';
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

function setTheme(t) {
  document.documentElement.dataset.theme = t; store.set('mat-theme', t);
  $('meta[name=theme-color]').content = { white: '#ffffff', black: '#000000', blue: '#0b2350' }[t] || '#ffffff';
}
setTheme(['white', 'black', 'blue'].includes(store.get('mat-theme')) ? store.get('mat-theme') : 'white');
const themeSelect = () => `<select data-theme-pick aria-label="Background colour">${['white', 'black', 'blue'].map(t =>
  `<option value="${t}" ${document.documentElement.dataset.theme === t ? 'selected' : ''}>${t[0].toUpperCase() + t.slice(1)}</option>`).join('')}</select>`;
document.addEventListener('change', e => { if (e.target.matches('[data-theme-pick]')) setTheme(e.target.value); });

function toast(msg, bad) {
  $('#toast').innerHTML = `<div class="${bad ? 'bad' : ''}">${esc(msg)}</div>`;
  clearTimeout(toast.t); toast.t = setTimeout(() => $('#toast').innerHTML = '', bad ? 5000 : 2800);
}
function connectionStatus() {
  const box = $('#connection-status');
  if (!box) return;
  const offline = !navigator.onLine;
  box.hidden = !offline;
  box.className = offline ? 'offline' : '';
  box.textContent = offline ? 'You are offline. This signed-in device can record sales and permitted changes; they are safely queued until Sync can send them.' : '';
}
async function api(url, method = 'GET', body) {
  let res;
  try {
    res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  } catch {
    connectionStatus();
    if (method === 'GET') {
      const cached = await OfflineStore.get(offlineScope, url) || (url === '/api/me' && await OfflineStore.getMeta('lastMe'));
      if (cached) return cached;
      throw new Error('This information has not been downloaded to this device yet. Connect once, then it will be available offline.');
    }
    const canQueue = me && offlineScope && !['/api/logout', '/api/login', '/api/register', '/api/recover', '/api/unlock', '/api/lock', '/api/agreements/draft', '/api/ai/assistant'].includes(url);
    if (!canQueue) throw new Error('This action needs a connection to the server.');
    await OfflineStore.enqueue({ scope: offlineScope, url, method, body }); updateSyncStatus();
    return { offlineQueued: true, type: body?.type, no: 'OFFLINE-SAVED' };
  }
  const data = await res.json().catch(() => ({ error: 'The server sent an unreadable reply' }));
  if (!res.ok) {
    if (data.code === 'signin' && me) { me = null; cart.clear(); closeModal(); showAuth('login'); }
    throw Object.assign(new Error(data.error || 'Request failed'), { code: data.code, details: data.details });
  }
  if (method === 'GET') {
    if (url === '/api/me' && data?.shop?.id && data?.user?.id) {
      offlineScope = `${data.shop.id}:${data.user.id}`;
      await OfflineStore.setMeta('lastMe', data); await OfflineStore.setMeta('lastScope', offlineScope);
    }
    if (offlineScope) await OfflineStore.put(offlineScope, url, data);
  }
  return data;
}
async function updateSyncStatus() {
  const badge = $('#offline-sync'); if (!badge || !offlineScope) return;
  const count = (await OfflineStore.queued(offlineScope)).length;
  badge.hidden = !count; badge.textContent = count ? `${count} change${count === 1 ? '' : 's'} waiting to sync` : '';
}
async function syncOfflineChanges() {
  if (!navigator.onLine || !offlineScope) return;
  try { const count = await OfflineStore.flush(offlineScope); if (count) toast(`${count} offline change${count === 1 ? '' : 's'} synchronized.`); }
  catch (e) { toast(e.message, true); }
  finally { updateSyncStatus(); }
}
async function prepareOfflineData() {
  if (!navigator.onLine || !me || !offlineScope) return;
  const urls = ['/api/dashboard', '/api/products', '/api/open', '/api/documents?type=sale', '/api/documents?type=invoice', '/api/credits', '/api/attendance', '/api/notices', '/api/mailbox', '/api/ai/status'];
  if (lead()) urls.push('/api/customers', '/api/inventory', '/api/agreements', '/api/expenses', '/api/suppliers', '/api/losses', '/api/purchase-orders', '/api/returns', '/api/deliveries', '/api/approvals', '/api/business-alerts');
  if (boss()) urls.push('/api/staff', '/api/cash-counts', '/api/staff-performance');
  const downloaded = await Promise.allSettled(urls.map(url => api(url)));
  return downloaded.filter(x => x.status === 'fulfilled').length;
}
// Runs an action, shows any error, and blocks double taps.
async function run(fn, button) {
  if (button) button.disabled = true;
  try { await fn(); } catch (e) { toast(e.message, true); }
  finally { if (button) button.disabled = false; }
}
const on = (sel, fn, root = document) => root.querySelectorAll(sel).forEach(el => el.onclick = () => run(() => fn(el), el));
function onSubmit(form, fn) {
  form.onsubmit = e => { e.preventDefault(); run(() => fn(Object.fromEntries(new FormData(form)), form), form.querySelector('[type=submit]')); };
}
const field = (label, name, attrs = '', value = '') => `<label>${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
const pinAttrs = 'type="password" inputmode="numeric" pattern="\\d{6}" maxlength="6" autocomplete="off"';
const passAttrs = 'type="password" minlength="8" autocomplete="new-password"';
const to64 = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const from64 = value => Uint8Array.from(atob(value), c => c.charCodeAt(0));
async function passwordVerifier(password, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return to64(await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: from64(salt), iterations: 210000, hash: 'SHA-256' }, key, 256));
}
async function rememberOfflineUnlock(password) {
  if (!offlineScope || !crypto.subtle || !password) return;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  await OfflineStore.setMeta(`unlock:${offlineScope}`, { salt: to64(salt), verifier: await passwordVerifier(password, to64(salt)) });
}
async function offlineGate() {
  if (navigator.onLine || offlineUnlocked) return true;
  const record = await OfflineStore.getMeta(`unlock:${offlineScope}`);
  if (!record) return false;
  return new Promise(resolve => {
    $('#app').innerHTML = `<div class="auth"><div class="brand"><img src="/icon-192.png" alt="">MAT Records</div><div class="card"><h1>Unlock offline data</h1><p class="muted">This device has downloaded data for ${esc(me.shop.name)}. Enter the last account password used on this device.</p><form>${field('Password', 'password', 'type="password" required autocomplete="current-password"')}<button class="primary" type="submit">Unlock offline app</button></form><p class="small muted">You must connect once to sign in on a new device or after changing this account password.</p></div></div>`;
    onSubmit($('#app form'), async v => {
      const test = await passwordVerifier(v.password, record.salt);
      if (test !== record.verifier) throw new Error('That password does not unlock this offline data');
      offlineUnlocked = true; resolve(true);
    });
  });
}

function modal(title, html) {
  closeModal();
  $('#modal').innerHTML = `<div class="back"><div class="box" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="row between"><h2>${esc(title)}</h2><button data-close>Close</button></div>${html}</div></div>`;
  $('[data-close]').onclick = closeModal;
  return $('#modal .box');
}
function closeModal() { if (stopCamera) { stopCamera(); stopCamera = null; } $('#modal').innerHTML = ''; }
const modalOpen = () => !!$('#modal').firstChild;

/* ---------- photos ---------- */
function loadImage(file) {
  return new Promise((ok, no) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => { URL.revokeObjectURL(url); ok(img); };
    img.onerror = () => { URL.revokeObjectURL(url); no(new Error('That picture could not be opened')); };
    img.src = url;
  });
}
function draw(img, max) {
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); return c;
}
const photoField = label => `<label>${label} <span class="muted">(optional)</span><input type="file" accept="image/*" capture="environment" data-photo></label><img class="preview" data-preview hidden alt="Chosen photo">`;
function bindPhoto(root) {
  const state = { data: null, busy: Promise.resolve() };
  const input = root.querySelector('[data-photo]');
  input.onchange = () => state.busy = run(async () => {
    state.data = null;
    if (!input.files[0]) return;
    // Small, compressed JPEGs remain available after a serverless restart and
    // fit safely inside the shared encrypted record store.
    state.data = draw(await loadImage(input.files[0]), 480).toDataURL('image/jpeg', .62);
    const p = root.querySelector('[data-preview]'); p.src = state.data; p.hidden = false;
  });
  return state;
}

/* ---------- sign in, register, recover ---------- */
function showAuth(mode) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const forms = {
    login: `${field('Business email <span class="muted">(boss)</span> or shop code <span class="muted">(manager / worker)</span>', 'shop', 'required autocapitalize="none"', store.get('mat-shop') || '')}
      ${field('Username <span class="muted">(manager / worker only; boss leaves this empty)</span>', 'username', 'autocapitalize="none" autocomplete="username"')}
      ${field('Password', 'password', 'type="password" required autocomplete="current-password"')}
      <p class="small muted">Staff must enter the exact <b>MAT-… shop code</b> shown on their access card, their username, and their password. A boss uses the business email and leaves username blank.</p>
      <button class="primary" type="submit">Sign in</button> <button type="button" class="link" data-mode="recover">Forgot password?</button>`,
    register: `<p class="muted small">This creates the <b>boss</b> account. The boss then signs up managers and workers.</p>
      ${field('Business name', 'name', 'required')}${field('Business email', 'email', 'type="email" required')}
      <div class="two">${field('Business phone <span class="muted">(prints on documents)</span>', 'phone', 'type="tel"')}${field('Shop address / location <span class="muted">(prints on documents)</span>', 'address')}</div>
      ${field('Your name', 'ownerName', 'required')}
      ${field('Password (8 or more characters)', 'password', passAttrs + ' required')}
      ${field('Type the password again', 'password2', passAttrs + ' required')}
      ${field('6-digit recovery PIN (keep it secret)', 'pin', pinAttrs + ' required')}
      <div class="two">${field('Closing time', 'closingTime', 'type="time" required', '20:00')}${field('Currency symbol or code', 'currency', 'required maxlength="6"', '$')}</div>
      ${field('Time zone', 'timezone', 'required', tz)}
      <button class="primary" type="submit">Create my shop</button>`,
    recover: `<h2>Reset password</h2><p class="muted small">For the boss and managers. Workers: ask the boss.</p>
      ${field('Business email or shop code', 'shop', 'required autocapitalize="none"', store.get('mat-shop') || '')}
      ${field('Username <span class="muted">(managers only. Boss: leave empty)</span>', 'username', 'autocapitalize="none"')}
      ${field('6-digit recovery PIN', 'pin', pinAttrs + ' required')}
      ${field('New password', 'password', passAttrs + ' required')}
      <button class="primary" type="submit">Change password</button> <button type="button" class="link" data-mode="login">Back to sign in</button>`
  };
  $('#app').innerHTML = `<div class="auth"><div class="row between"><div class="brand"><img src="/icon-192.png" alt="">MAT Records</div>${themeSelect()}</div>
    <p class="muted" style="margin-top:1rem">Prices, sales, receipts and daily records for your shop.</p>
    <div class="tabs"><button data-mode="login" class="${mode === 'login' ? 'primary' : ''}">Sign in</button><button data-mode="register" class="${mode === 'register' ? 'primary' : ''}">Register a business</button></div>
    <form class="card">${forms[mode]}</form>${installButton()}</div>`;
  on('[data-mode]', el => showAuth(el.dataset.mode));
  bindInstall();
  onSubmit($('#app form'), async v => {
    if (mode === 'register') {
      if (v.password !== v.password2) throw new Error('The two passwords do not match');
      const { shopCode } = await api('/api/register', 'POST', v);
      store.set('mat-shop', v.email);
      await boot();
      await rememberOfflineUnlock(v.password);
      modal('Your shop is ready', `<p>Your shop registration code:</p><p class="code">${esc(shopCode)}</p>
        <p>Managers and workers type this code to sign in. Go to <b>Staff</b> to sign them up. You can find the code there again.</p>`);
    } else if (mode === 'login') {
      await api('/api/login', 'POST', v); store.set('mat-shop', v.shop); await boot(); await rememberOfflineUnlock(v.password);
    } else {
      await api('/api/recover', 'POST', v); showAuth('login'); toast('Password changed. Sign in with the new one.');
    }
  });
}

function showStorageSetup(details = {}) {
  const missing = Array.isArray(details.missing) && details.missing.length ? details.missing.join(', ') : 'FIREBASE_SERVICE_ACCOUNT_JSON';
  $('#app').innerHTML = `<div class="auth"><div class="row between"><div class="brand"><img src="/icon-192.png" alt="">MAT Records</div>${themeSelect()}</div>
    <div class="card"><h1>Finish secure online storage</h1>
      <p>MAT Records is online, but it cannot create accounts until its private Firebase server identity is installed in Vercel. The Firebase web configuration and browser cache cannot replace this identity.</p>
      <p class="small"><b>Vercel has not received a valid:</b> ${esc(missing)}</p>
      <ol class="small"><li>Firebase Console → <b>Project settings</b> → <b>Service accounts</b>.</li><li>Choose <b>Generate new private key</b> and keep the downloaded file private.</li><li>Vercel → Project → Settings → Environment Variables → add <b>FIREBASE_SERVICE_ACCOUNT_JSON</b> with the complete downloaded JSON on one line. Select <b>Production</b>.</li><li>Redeploy the latest Git commit, then use <b>Try again</b>.</li></ol>
      <p class="small muted">For offline use, sign in once after cloud storage is working. The installed app then keeps a protected device cache and sync queue. Browser-only storage is not safe for shared shop accounts, payments, or records.</p>
      <button class="primary" id="retry">Try again</button> <button id="backauth">Back to sign in</button></div>${installButton()}</div>`;
  $('#retry').onclick = boot; $('#backauth').onclick = () => showAuth('login'); bindInstall();
}

/* ---------- app shell ---------- */
async function boot() {
  if (publicProductCode) return showPublicProduct(publicProductCode);
  try { me = await api('/api/me'); }
  catch (e) {
    me = null;
    if (e.code === 'signin') return showAuth('login');
    if (e.code === 'persistence_setup') return showStorageSetup(e.details);
    $('#app').innerHTML = `<div class="center"><p>${esc(e.message)}</p><button class="primary" id="retry">Try again</button></div>`;
    $('#retry').onclick = boot; return;
  }
  offlineScope = offlineScope || (me?.shop?.id && me?.user?.id ? `${me.shop.id}:${me.user.id}` : '') || await OfflineStore.getMeta('lastScope') || '';
  if (!await offlineGate()) {
    me = null;
    $('#app').innerHTML = `<div class="auth"><div class="card"><h1>Offline sign-in needs setup</h1><p class="muted">Connect to the internet and sign in once on this device. MAT Records will then download your permitted data and enable secure offline access.</p></div></div>`;
    return;
  }
  tab = 'dashboard'; cart.clear(); search = ''; recRange = null; snoozed = '';
  await syncOfflineChanges();
  products = await api('/api/products');
  const downloaded = await prepareOfflineData();
  closeModal(); shell(); await go('dashboard');
  if (pendingScan) { const code = pendingScan; pendingScan = null; history.replaceState(null, '', '/'); found(code); }
  else { checkDayEnd(); checkCreditAlerts(); checkMailbox(); checkStoreHealth(); }
  if (navigator.onLine && downloaded) toast('Offline data is ready on this device.');
}
async function showPublicProduct(code) {
  $('#app').innerHTML = '<div class="center"><p class="muted">Looking up product…</p></div>';
  try {
    const res = await fetch(`/api/public/products/${encodeURIComponent(code)}`); const product = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(product.error || 'This product is unavailable');
    document.title = `${product.name} — ${product.business}`;
    $('#app').innerHTML = `<main style="max-width:560px;margin:3rem auto;padding:1rem"><section class="card" style="text-align:center"><p class="eyebrow">${esc(product.business)}</p>${product.photoData ? `<img src="${esc(product.photoData)}" alt="${esc(product.name)}" style="width:min(100%,340px);max-height:320px;object-fit:contain;border-radius:14px">` : '<div class="pic" style="margin:0 auto;font-size:2rem">Product</div>'}<h1>${esc(product.name)}</h1>${product.brand ? `<p class="muted">${esc(product.brand)}</p>` : ''}<p class="price" style="font-size:2rem">${esc(Docs.fmt({ currency: product.currency }, product.price))}</p>${product.description ? `<p style="white-space:pre-wrap">${esc(product.description)}</p>` : ''}<p class="small muted">Price and product information only. This page cannot access business records, staff, customers, or shop controls.</p></section></main>`;
  } catch (e) { $('#app').innerHTML = `<main class="center"><h1>Product unavailable</h1><p class="muted">${esc(e.message)}</p></main>`; }
}
function shell() {
  const tabs = [['dashboard', 'Home'], ['sell', 'New sale'], ['open', 'Invoices & pending'], ['receipts', 'Receipts'], ['products', 'Products'], ...(lead() ? [['customers', 'Customers']] : []),
    ...(boss() ? [['records', 'Records 🔒'], ['staff', 'Staff'], ['settings', 'Settings']] : []), ['credit', 'Credit'], ...(lead() ? [['agreements', 'Credit agreements']] : []), ['account', 'My account']]
    .filter(t => (t[0] !== 'products' || lead()) && (!me.shop.locked || boss() || ['dashboard', 'account'].includes(t[0])));
  $('#app').innerHTML = `<header><div class="inner"><div class="row between">
      <div class="brand"><img src="/icon-192.png" alt=""><div><div>MAT Records</div><div class="small muted">${esc(me.shop.name)} · ${esc(me.user.name)} <span class="badge">${esc(me.user.role)}</span></div></div></div>
      <div class="row"><span class="badge" id="offline-sync" hidden></span><button id="syncnow" title="Download permitted data and send saved offline changes">Sync</button>${themeSelect()}<button id="logout">Sign out</button></div></div>
    <nav>${tabs.map(([k, n]) => `<button data-tab="${k}">${n}</button>`).join('')}${!me.shop.locked || boss() ? `${lead() ? '<button data-tab="expenses">Expenses</button><button data-tab="suppliers">Suppliers</button><button data-tab="losses">Loss &amp; damage</button><button data-tab="operations">Operations</button>' : ''}<button data-tab="attendance">Attendance</button><button data-tab="cash">Cash count</button><button data-tab="mailbox">Mailbox</button><button data-tab="ai">Business AI</button>${boss() ? '<button data-tab="profit">Profit</button>' : ''}` : ''}</nav></div></header><main></main><div id="cartbar"></div>`;
  on('[data-tab]', el => go(el.dataset.tab));
  on('#logout', async () => { await api('/api/logout', 'POST', {}); me = null; cart.clear(); showAuth('login'); });
  on('#syncnow', async () => { await syncOfflineChanges(); await prepareOfflineData(); toast('This device has been synchronized for offline work.'); });
  updateSyncStatus();
}
async function go(name, quiet = false) {
  if (tab === 'records' && name !== 'records' && boss()) await api('/api/lock', 'POST', {});
  tab = name;
  document.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  if (!quiet) {
  $('main').innerHTML = '<p class="muted">Loading…</p>';
  }
  $('#cartbar').innerHTML = '';
  await ({ dashboard: viewDashboard, sell: viewSell, open: viewOpen, receipts: () => viewDocuments('sale'), products: viewProducts, customers: viewCustomers, expenses: viewExpenses, suppliers: viewSuppliers, losses: viewLosses, operations: viewOperations, attendance: viewAttendance, cash: viewCash, profit: viewProfitFixed, mailbox: viewMailbox, ai: viewAiEnhanced, notices: viewNotices, records: viewRecords, staff: viewStaff, settings: viewSettings, credit: viewCredit, agreements: viewAgreements, account: viewAccount })[name]();
}
async function refreshActiveView() {
  // Sync fresh data in the background. Re-rendering whole pages resets AI
  // conversations, carts, forms and scroll position, so it is deliberately
  // avoided. Screens refresh on their own next navigation or action.
  if (autoRefreshing || !me || !navigator.onLine || document.hidden) return;
  autoRefreshing = true;
  try { me = await api('/api/me'); await prepareOfflineData(); }
  catch {}
  finally { autoRefreshing = false; }
}

/* ---------- role-aware operational dashboard ---------- */
async function viewDashboard() {
  const d = await api('/api/dashboard');
  if (me.shop.locked && !boss()) {
    $('main').innerHTML = `<div class="store-locked"><span aria-hidden="true">Locked</span><h1>Store locked by the boss</h1><p>You are signed in to ${esc(me.shop.name)}, but all store actions are temporarily disabled.</p><p class="muted">You can sign out or wait for the boss to open the store again.</p></div>`;
    return;
  }
  const greeting = new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 18 ? 'Good afternoon' : 'Good evening';
  const action = (id, label, primary) => `<button ${primary ? 'class="primary"' : ''} data-go="${id}">${label}</button>`;
  const stat = (label, value, detail = '') => `<div class="stat"><span class="small muted">${label}</span><b>${value}</b>${detail ? `<span class="small muted">${detail}</span>` : ''}</div>`;
  const low = d.lowStock.slice(0, 5).map(p => `<div class="line"><div class="grow"><b>${esc(p.name)}</b><div class="small muted">${esc(p.category || 'Uncategorised')}</div></div><span class="low">${p.stock === 0 ? 'Out of stock' : `${p.stock} left`}</span></div>`).join('') || '<p class="muted">Stock levels look healthy.</p>';
  const recent = d.recent.map(t => `<div class="line"><div class="grow"><b>${esc(t.no)}</b><div class="small muted">${esc(t.items.map(i => `${i.qty} × ${i.name}`).join(', '))} · ${esc(Docs.when(me.shop, t.at))}</div></div><div class="right"><b>${money(t.total)}</b><button class="link" data-doc="${t.id}">Receipt</button></div></div>`).join('') || '<p class="muted">No completed sales for this business day yet.</p>';
  const activity = d.activity.map(a => `<div class="line"><div class="grow">${esc(a.action)}<div class="small muted">${esc(a.by)} · ${esc(Docs.when(me.shop, a.at))}</div></div></div>`).join('') || '<p class="muted">Activity will appear here as the team works.</p>';
  const top = d.topProducts.map(p => `<div class="line"><div class="grow"><b>${esc(p.name)}</b><div class="small muted">${p.quantity} sold</div></div><b>${money(p.total)}</b></div>`).join('') || '<p class="muted">No product sales to rank yet.</p>';
  $('main').innerHTML = `<section class="welcome"><div><p class="eyebrow">${esc(me.shop.name)}</p><h1>${greeting}, ${esc(me.user.name)}</h1><p class="muted">Your business is <span class="badge status-${d.status === 'OPEN' ? 'open' : 'review'}">${esc(d.status)}</span> · ${esc(d.today)}</p></div><div class="row">${action('sell', 'New sale', true)}${action('products', 'Products')}</div></section>
    <div class="stats">${stat("Today's sales", money(d.salesTotal), `${d.transactions} transaction${d.transactions === 1 ? '' : 's'}`)}${stat('Items sold', d.itemsSold, 'Completed sales only')}${stat('Products', d.productCount, `${d.lowStock.length} need attention`)}${stat(lead() ? 'Customers' : 'Team members', lead() ? d.customerCount : d.staffCount, d.pendingCount ? `${d.pendingCount} pending` : 'No pending work')}</div>
    <div class="dashboard-grid"><section class="card"><div class="row between"><h2>Quick actions</h2><span class="small muted">Get work done faster</span></div><div class="quick-actions">${action('sell', 'New sale / receipt', true)}${action('open', 'Create invoice')}${action('receipts', 'Receipts')}${lead() ? action('products', 'Add product') : ''}${boss() ? action('records', 'View records') : action('account', 'My account')}</div></section>
      <section class="card"><div class="row between"><h2>Low stock</h2>${lead() ? action('products', 'Manage') : ''}</div>${low}</section>
      <section class="card"><div class="row between"><h2>Recent sales</h2>${boss() ? action('records', 'All records') : ''}</div>${recent}</section>
      <section class="card"><h2>Top products today</h2>${top}</section>
      <section class="card"><h2>Recent activity</h2>${activity}</section></div>`;
  on('[data-go]', el => go(el.dataset.go));
  on('[data-doc]', el => showDocument(d.recent.find(t => t.id === el.dataset.doc)));
}

/* ---------- selling ---------- */
const picture = p => (p.photoData || p.photo) ? `<img class="pic" src="${p.photoData ? esc(p.photoData) : `/photos/${esc(p.photo)}`}" alt="${esc(p.name)}" loading="lazy">` : `<div class="pic" aria-hidden="true">${esc(p.name.slice(0, 2).toUpperCase())}</div>`;
const stockText = p => p.stock === null ? '' : `<span class="small ${p.stock <= (Number.isInteger(p.minStock) ? p.minStock : 5) ? 'low' : 'muted'}">${p.stock === 0 ? 'Out of stock' : p.stock + ' in stock'}${p.minStock !== undefined ? ` · alert at ${p.minStock}` : ''}</span>`;
const matches = p => !search || [p.name, p.code, p.sku, p.category, p.brand, p.description, p.barcode].join(' ').toLowerCase().includes(search.toLowerCase());

async function viewSell() {
  products = await api('/api/products');
  $('main').innerHTML = `<div class="row"><input class="grow" id="search" type="search" placeholder="Search name, SKU, code or barcode" aria-label="Search products" style="margin:0"><button class="primary" id="scan">Scan QR</button></div><div class="grid" id="grid"></div>`;
  const box = $('#search'); box.value = search;
  box.oninput = () => { search = box.value; sellGrid(); };
  // A USB or Bluetooth scanner types the code and presses Enter.
  box.onkeydown = e => { if (e.key === 'Enter' && box.value.trim() && lookup(box.value)) { const v = box.value; box.value = search = ''; sellGrid(); found(v); } };
  on('#scan', scanner);
  sellGrid(); cartBar();
}
function sellGrid() {
  const list = products.filter(matches);
  $('#grid').innerHTML = list.map(p => `<div class="product">${picture(p)}<h3>${esc(p.name)}</h3><div class="price">${money(p.price)}</div>${stockText(p)}
    <div class="row" style="margin-top:auto"><button data-add="${p.id}" class="primary">Add</button><button data-view="${p.id}">Open</button></div></div>`).join('') ||
    `<p class="muted">${products.length ? 'No product matches your search.' : lead() ? 'No products yet. Open the Products tab to add your first one.' : 'No products yet. Ask the boss to add them.'}</p>`;
  on('[data-add]', el => addToCart(el.dataset.add), $('#grid'));
  on('[data-view]', el => productActions(products.find(p => p.id === el.dataset.view)), $('#grid'));
}
function addToCart(pid, qty = 1) { cart.set(pid, (cart.get(pid) || 0) + qty); cartBar(); toast('Added to cart'); }
const cartTotal = () => [...cart].reduce((a, [pid, q]) => a + (products.find(p => p.id === pid)?.price || 0) * q, 0);
function cartBar() {
  const n = [...cart.values()].reduce((a, b) => a + b, 0);
  if (tab !== 'sell') return;
  $('#cartbar').innerHTML = n ? `<div class="cartbar"><button class="primary" id="opencart">Cart: ${n} item${n > 1 ? 's' : ''} · ${money(cartTotal())}</button></div>` : '';
  on('#opencart', openCart);
}
function openCart() {
  if (!cart.size) { closeModal(); return cartBar(); }
  const discountOk = boss() || (me.user.role === 'manager' && me.shop.managerCanDiscount);
  const m = modal('Cart', `${[...cart].map(([pid, q]) => { const p = products.find(x => x.id === pid); return `<div class="line"><div class="grow"><b>${esc(p.name)}</b><div class="small muted">${money(p.price)} each</div></div>
      <input type="number" min="1" value="${q}" data-qty="${pid}" aria-label="Quantity of ${esc(p.name)}"><button class="danger" data-remove="${pid}">Remove</button></div>`; }).join('')}
    <p class="price" style="margin:.8rem 0">Subtotal: <span id="sub">${money(cartTotal())}</span></p>
    <form><div class="two">${field('Customer name <span class="muted">(optional)</span>', 'customer')}${field('Customer phone or email <span class="muted">(optional)</span>', 'customerContact')}
      <label>Payment type<select name="payment">${['Cash', 'Card', 'Bank transfer', 'Mobile money', 'Other'].map(x => `<option>${x}</option>`).join('')}</select></label>
      ${field('Invoice due date <span class="muted">(invoices only)</span>', 'due', 'type="date"')}
      ${discountOk ? field('Discount amount', 'discount', 'type="number" step="0.01" min="0"') : ''}</div>
    ${field('Note <span class="muted">(optional)</span>', 'note')}${photoField('Photo of the goods sold')}
    ${me.shop.taxRate ? `<p class="small muted">Tax of ${esc(me.shop.taxRate)}% is added at the end.</p>` : ''}
    <div class="row"><button class="primary grow" data-type="sale">Sold</button><button class="grow" data-type="process">In process</button><button class="grow" data-type="invoice">Create invoice</button></div></form>`);
  m.querySelectorAll('[data-qty]').forEach(i => i.onchange = () => { cart.set(i.dataset.qty, Math.max(1, Math.floor(+i.value) || 1)); i.value = cart.get(i.dataset.qty); $('#sub').textContent = Docs.fmt(me.shop, cartTotal()); cartBar(); });
  on('[data-remove]', el => { cart.delete(el.dataset.remove); cartBar(); openCart(); }, m);
  const photo = bindPhoto(m); if (p?.photoData) { const preview = m.querySelector('[data-preview]'); preview.src = p.photoData; preview.hidden = false; }
  const form = m.querySelector('form'); form.onsubmit = e => e.preventDefault();
  let requestId = uid(), sending = false;
  on('[data-type]', async el => {
    if (sending) return; sending = true;
    try {
      await photo.busy;
      const v = Object.fromEntries(new FormData(form));
      const t = await api('/api/txns', 'POST', { ...v, type: el.dataset.type, requestId: requestId + el.dataset.type, photoData: photo.data, items: [...cart].map(([productId, qty]) => ({ productId, qty })) });
      cart.clear(); await go('sell'); showDocument(t);
    } finally { sending = false; }
  }, m);
}
function productActions(p) {
  const m = modal(p.name, `${p.photo ? `<img class="preview" src="/photos/${esc(p.photo)}" alt="${esc(p.name)}">` : ''}
    <p class="price" style="font-size:2rem">${money(p.price)}</p><p class="muted small">Code ${esc(p.code)}</p>${stockText(p)}
    <label style="margin-top:.8rem">Quantity<input id="qty" type="number" min="1" value="1"></label>${photoField('Photo of the item')}
    <div class="row"><button class="primary grow" data-act="sale">Sold</button><button class="grow" data-act="process">In process</button><button class="grow" data-act="check">Checking price</button></div>
    <button class="link" id="tocart">Add to cart (to sell with other items or make an invoice)</button>`);
  const photo = bindPhoto(m), requestId = uid();
  const qty = () => Math.max(1, Math.floor(+m.querySelector('#qty').value) || 1);
  let sending = false;
  on('[data-act]', async el => {
    if (sending) return; sending = true;
    try {
      await photo.busy;
      const type = el.dataset.act;
      const t = await api('/api/txns', 'POST', { type, requestId: requestId + type, photoData: photo.data, items: [{ productId: p.id, qty: qty() }] });
      closeModal(); if (tab === 'sell') await go('sell');
      if (type === 'check') toast(`Price check saved: ${p.name} is ${Docs.fmt(me.shop, p.price)}`); else showDocument(t);
    } finally { sending = false; }
  }, m);
  on('#tocart', () => { addToCart(p.id, qty()); closeModal(); }, m);
}
function showDocument(t) {
  if (t.offlineQueued) { toast('Saved offline. It will sync and receive its final receipt or invoice number when connected.'); return; }
  const canvas = Docs.transaction(me.shop, t);
  const title = { sale: 'Sale saved', invoice: 'Invoice created', process: 'Saved as in process', check: 'Price check' }[t.type];
  docModal(boss() && tab === 'records' ? t.no : title, canvas, `${me.shop.name}-${t.no}`.replace(/[^\w-]+/g, '_'));
}
function docModal(title, canvas, file) {
  const url = canvas.toDataURL('image/png');
  const m = modal(title, `<div class="row"><button class="primary" id="doprint">Print</button><button id="dopng">Save as picture</button><button id="dopdf">Save as PDF</button><button id="dodoc">Save as Word document</button></div><img class="docimg" src="${url}" alt="${esc(title)} document">`);
  on('#doprint', () => printHtml(`<img src="${url}" alt="">`), m);
  on('#dopng', () => new Promise(ok => canvas.toBlob(b => { Docs.download(b, file + '.png'); ok(); })), m);
  on('#dopdf', () => Docs.download(Docs.pdfBlob(canvas), file + '.pdf'), m);
  on('#dodoc', () => Docs.download(new Blob([`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title></head><body><img src="${url}" style="max-width:100%" alt="${esc(title)}"></body></html>`], { type: 'application/msword' }), file + '.doc'), m);
}
function showStaffAccessCard(staff, password, reset) {
  const canvas = Docs.staffAccessCard(me.shop, { ...staff, password, loginUrl: location.origin + '/' });
  const file = `${me.shop.name}-${staff.username}-staff-access-card`.replace(/[^\w-]+/g, '_');
  docModal(`${password ? (reset ? 'Updated' : 'New') : 'Staff'} access card: ${staff.name}`, canvas, file);
}
async function printHtml(html) {
  $('#print').innerHTML = html;
  await Promise.all([...$('#print').querySelectorAll('img')].map(i => i.decode().catch(() => {})));
  window.print();
}

/* ---------- QR scanning ---------- */
function lookup(raw) {
  let v = String(raw).trim();
  try { v = new URL(v).searchParams.get('p') || v; } catch {}
  return products.find(p => p.code === v.toUpperCase() || (p.barcode && p.barcode === v));
}
function found(raw) {
  const p = lookup(raw);
  if (p) productActions(p); else toast('No product in this shop has that code', true);
}
function readQr(canvas) {
  const d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  return jsQR(d.data, d.width, d.height)?.data;
}
async function scanner() {
  const m = modal('Scan product', `<video playsinline muted></video><p class="small muted" id="camnote">Point the camera at the QR label.</p>
    <label>Or take a picture of the QR label<input type="file" accept="image/*" capture="environment" id="qrfile"></label>
    <form class="row"><input class="grow" name="code" placeholder="Or type the product code" aria-label="Product code" required style="margin:0"><button type="submit">Find</button></form>`);
  onSubmit(m.querySelector('form'), v => found(v.code));
  m.querySelector('#qrfile').onchange = e => run(async () => {
    if (!e.target.files[0]) return;
    const img = await loadImage(e.target.files[0]);
    const value = readQr(draw(img, 1200)) || readQr(draw(img, 600));
    if (!value) throw new Error('No QR code seen. Move closer and try again.');
    found(value);
  });
  const video = m.querySelector('video');
  let stream, alive = true;
  stopCamera = () => { alive = false; stream?.getTracks().forEach(t => t.stop()); };
  try {
    const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    if (!alive) return s.getTracks().forEach(t => t.stop());
    stream = s; video.srcObject = s; await video.play();
    const frame = () => {
      if (!alive) return;
      if (video.videoWidth) {
        const k = Math.min(1, 800 / video.videoWidth), c = document.createElement('canvas');
        c.width = video.videoWidth * k; c.height = video.videoHeight * k;
        c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
        const value = readQr(c); if (value) return found(value);
      }
      setTimeout(frame, 200);
    };
    frame();
  } catch {
    if (!alive) return;
    video.hidden = true;
    m.querySelector('#camnote').textContent = 'Live camera is not available here (it needs permission and a secure https address). Use one of the options below.';
  }
}

/* ---------- pending orders and unpaid invoices ---------- */
async function viewOpen() {
  const list = await api('/api/open');
  $('main').innerHTML = `<div class="row between"><div><h1>Invoices & pending work</h1><p class="muted">Create an invoice here. When it is paid, stock is updated and a receipt is created.</p></div><div class="row"><button class="primary" id="newinvoice">Create invoice</button><button id="invoicehistory">Invoice history</button></div></div><div style="margin-top:1rem">${list.map(t => `<div class="card">
    <div class="row between"><b>${esc(t.no)}</b><span class="badge">${esc(t.status)}</span></div>
    <p>${t.items.map(i => `${i.qty} × ${esc(i.name)}`).join(', ')}</p>
    <p class="price">${money(t.total)}</p><p class="small muted">${esc(Docs.when(me.shop, t.at))} · ${esc(t.by)}${t.customer ? ' · for ' + esc(t.customer) : ''}</p>
    <div class="row"><button class="primary" data-done="${t.id}">${t.type === 'invoice' ? 'Mark as paid' : 'Sold'}</button><button data-doc="${t.id}">View / print</button>${lead() ? `<button class="danger" data-cancel="${t.id}">Cancel</button>` : ''}</div></div>`).join('') || '<p class="muted">Nothing is waiting.</p>'}</div>`;
  on('[data-doc]', el => showDocument(list.find(t => t.id === el.dataset.doc)));
  on('#newinvoice', () => createDocument('invoice'));
  on('#invoicehistory', () => viewDocuments('invoice'));
  on('[data-done]', el => {
    const m = modal('Confirm payment', `<form><label>Payment type<select name="payment">${['Cash', 'Card', 'Bank transfer', 'Mobile money', 'Other'].map(x => `<option>${x}</option>`).join('')}</select></label><button type="submit" class="primary">Save as sold</button></form>`);
    onSubmit(m.querySelector('form'), async v => { const sale = await api(`/api/open/${el.dataset.done}/complete`, 'POST', v); await go('open'); showDocument(sale); });
  });
  on('[data-cancel]', async el => { if (confirm('Cancel this order or invoice?')) { await api(`/api/open/${el.dataset.cancel}/cancel`, 'POST', {}); await go('open'); } });
}

/* ---------- receipts and invoices ---------- */
async function viewDocuments(type) {
  const list = await api(`/api/documents?type=${type}`);
  const isReceipt = type === 'sale';
  $('main').innerHTML = `<div class="row between"><div><h1>${isReceipt ? 'Receipts' : 'Invoices'}</h1><p class="muted">${isReceipt ? 'Completed sales with printable/downloadable receipts.' : 'Invoices created by your team.'}</p></div><div class="row"><button class="primary" id="newdocument">Create ${isReceipt ? 'receipt' : 'invoice'}</button><button id="otherdocument">${isReceipt ? 'Scan product' : 'Pending invoices'}</button></div></div>
    <div style="margin-top:1rem">${list.map(t => `<div class="card"><div class="row between"><div><b>${esc(t.no)}</b><div class="small muted">${esc(Docs.when(me.shop, t.at))} · ${esc(t.by)}${t.customer ? ` · ${esc(t.customer)}` : ''}</div></div><div class="right"><span class="badge">${esc(t.status)}</span><b>${money(t.total)}</b></div></div><p class="small">${t.items.map(i => `${i.qty} × ${esc(i.name)}`).join(', ')}</p>${t.voidReason ? `<p class="low small">Voided: ${esc(t.voidReason)}</p>` : ''}<div class="row"><button data-doc="${t.id}">Open / print / download</button>${boss() && isReceipt && t.status === 'completed' ? `<button class="danger" data-void-document="${t.id}">Delete receipt</button>` : ''}${boss() && !isReceipt && t.status === 'unpaid' ? `<button class="danger" data-cancel-invoice="${t.id}">Delete invoice</button>` : ''}</div></div>`).join('') || `<div class="card"><p class="muted">No ${isReceipt ? 'receipts' : 'invoices'} yet.</p></div>`}</div>`;
  on('#newdocument', () => createDocument(isReceipt ? 'sale' : 'invoice'));
  on('#otherdocument', () => isReceipt ? scanner() : go('open'));
  on('[data-doc]', el => showDocument(list.find(t => t.id === el.dataset.doc)));
  on('[data-void-document]', el => voidReceipt(list.find(t => t.id === el.dataset.voidDocument)));
  on('[data-cancel-invoice]', el => cancelInvoice(list.find(t => t.id === el.dataset.cancelInvoice)));
}

function voidReceipt(receipt) {
  if (!confirm(`Delete receipt ${receipt.no}? It will be safely voided, remain in the protected audit trail, and tracked stock will be returned.`)) return;
  const perform = async () => {
    const reason = prompt('Reason for deleting / voiding this receipt:');
    if (!reason?.trim()) return;
    await api(`/api/records/${receipt.id}/void`, 'POST', { reason });
    await go('receipts'); toast('Receipt voided and retained in the audit trail');
  };
  run(async () => {
    try { await perform(); }
    catch (e) { if (e.code !== 'locked') throw e; askPassword(perform, 'Confirm your boss password to void this receipt.'); }
  });
}
function cancelInvoice(invoice) {
  if (!confirm(`Delete invoice ${invoice.no}? It will be cancelled and kept in the audit trail.`)) return;
  run(async () => { await api(`/api/open/${invoice.id}/cancel`, 'POST', {}); await viewDocuments('invoice'); toast('Invoice cancelled and retained in the audit trail'); });
}

// Creates a receipt or invoice in a modal that belongs to its own page. The
// server still supplies prices and validates stock, so this screen cannot
// tamper with an official price or complete duplicate transactions.
async function createDocument(type) {
  products = await api('/api/products');
  const title = type === 'sale' ? 'Create receipt' : 'Create invoice';
  return createDocumentBuilder(type, title);
  const productRows = products.map(p => `<div class="line"><label class="grow"><input type="checkbox" data-product="${p.id}"> <b>${esc(p.name)}</b><span class="small muted"> · ${money(p.price)} · ${p.stock === null ? 'stock not tracked' : `${p.stock} in stock`}</span></label><input data-quantity="${p.id}" type="number" min="1" max="100000" value="1" aria-label="Quantity of ${esc(p.name)}"></div>`).join('') || '<p class="muted">No products are available. Add a product first.</p>';
  const m = modal(title, `<p class="muted">Select products, then save. ${type === 'sale' ? 'A receipt will be created immediately.' : 'The invoice remains pending until it is marked as paid.'}</p><form><div class="card compact-list">${productRows}</div><div class="two">${field('Customer name <span class="muted">(optional)</span>', 'customer')}${field('Customer phone or email <span class="muted">(optional)</span>', 'customerContact')}${type === 'sale' ? `<label>Payment type<select name="payment">${['Cash', 'Card', 'Bank transfer', 'Mobile money', 'Other'].map(x => `<option>${x}</option>`).join('')}</select></label>` : field('Payment due date <span class="muted">(optional)</span>', 'due', 'type="date"')}</div>${field('Note <span class="muted">(optional)</span>', 'note')}<button class="primary" type="submit">${type === 'sale' ? 'Create receipt' : 'Create invoice'}</button></form>`);
  onSubmit(m.querySelector('form'), async values => {
    const items = [...m.querySelectorAll('[data-product]:checked')].map(check => ({ productId: check.dataset.product, qty: Math.max(1, Math.floor(Number(m.querySelector(`[data-quantity="${check.dataset.product}"]`).value) || 1)) }));
    if (!items.length) throw new Error('Select at least one product');
    const transaction = await api('/api/txns', 'POST', { ...values, type, items, requestId: uid() });
    closeModal(); await go(type === 'sale' ? 'receipts' : 'open'); showDocument(transaction);
  });
}

function createDocumentBuilder(type, title) {
  const m = modal(title, `<form class="document-builder"><p class="muted">${type === 'sale' ? 'Create a receipt directly from this page.' : 'Create an invoice directly from this page; it stays pending until marked paid.'}</p>
    <section class="builder-section"><div class="section-title"><span>1</span><div><b>Add items</b><p>Search your products, or add a custom item when it is not in your catalogue.</p></div></div><label class="search-field"><span class="sr-only">Find a product</span><input id="document-product-search" type="search" autocomplete="off" placeholder="Start typing a product name..."></label><div id="document-search-results" class="search-results"></div><button type="button" id="add-custom-document-item">+ Add custom item and price</button><p class="small muted">Custom items do not change product stock.</p><div id="document-items" class="document-items"></div></section>
    <section class="builder-section"><div class="section-title"><span>2</span><div><b>Customer and payment</b><p>Customer details are optional and saved with the document.</p></div></div><div class="two">${field('Customer name <span class="muted">(optional)</span>', 'customer')}${field('Customer phone or email <span class="muted">(optional)</span>', 'customerContact')}${type === 'sale' ? `<label>Payment type<select name="payment">${['Cash', 'Card', 'Bank transfer', 'Mobile money', 'Other'].map(x => `<option>${x}</option>`).join('')}</select></label>` : field('Payment due date <span class="muted">(optional)</span>', 'due', 'type="date"')}</div></section>
    <section class="builder-section"><div class="section-title"><span>3</span><div><b>Review and create</b><p>Catalogue prices stay protected; custom items use the price entered above.</p></div></div>${field('Note <span class="muted">(optional)</span>', 'note')}<div class="document-total"><span>Total</span><b id="document-total">${money(0)}</b></div><button class="primary" type="submit">${type === 'sale' ? 'Create receipt' : 'Create invoice'}</button></section></form>`);
  const selected = new Map(), search = m.querySelector('#document-product-search'), results = m.querySelector('#document-search-results'), itemsBox = m.querySelector('#document-items'), total = m.querySelector('#document-total');
  const canSetPrice = boss() || (me.user.role === 'manager' && me.shop.managerCanPrice);
  const find = raw => products.filter(p => [p.name, p.sku, p.code, p.barcode, p.category].join(' ').toLowerCase().includes(String(raw).toLowerCase())).slice(0, 6);
  const renderItems = () => {
    itemsBox.innerHTML = [...selected.entries()].map(([productId, line]) => {
      if (line.custom) return `<div class="document-item"><div class="grow"><label class="document-custom-name">Item name<input data-document-name="${productId}" maxlength="100" value="${esc(line.name)}" aria-label="Custom item name"></label><span>Custom item - stock is not changed</span></div><input data-document-qty="${productId}" type="number" min="1" max="100000" value="${line.qty}" aria-label="Quantity of custom item"><label class="document-price">Price<input data-document-price="${productId}" type="number" min="0" step="0.01" value="${(line.price / 100).toFixed(2)}" aria-label="Price for ${esc(line.name || 'custom item')}"></label><button class="danger" type="button" data-document-remove="${productId}">Remove</button></div>`;
      const p = products.find(x => x.id === productId);
      return `<div class="document-item"><div class="grow"><b>${esc(p.name)}</b><span>Catalogue: ${money(p.price)}${p.stock === null ? '' : ` - ${p.stock} in stock`}</span></div><input data-document-qty="${p.id}" type="number" min="1" max="100000" value="${line.qty}" aria-label="Quantity of ${esc(p.name)}">${canSetPrice ? `<label class="document-price">Price<input data-document-price="${p.id}" type="number" min="0" step="0.01" value="${(line.price / 100).toFixed(2)}" aria-label="Selling price for ${esc(p.name)}"></label>` : `<b class="line-price">${money(line.price)}</b>`}<button class="danger" type="button" data-document-remove="${p.id}">Remove</button></div>`;
    }).join('') || '<p class="empty-items">No products added yet.</p>';
    total.textContent = Docs.fmt(me.shop, [...selected.values()].reduce((sum, line) => sum + line.price * line.qty, 0));
    itemsBox.querySelectorAll('[data-document-qty]').forEach(input => input.onchange = () => { const line = selected.get(input.dataset.documentQty); line.qty = Math.max(1, Math.floor(Number(input.value) || 1)); renderItems(); });
    itemsBox.querySelectorAll('[data-document-price]').forEach(input => input.onchange = () => { const line = selected.get(input.dataset.documentPrice); line.price = Math.max(0, Math.round(Number(input.value) * 100) || 0); renderItems(); });
    itemsBox.querySelectorAll('[data-document-name]').forEach(input => input.onchange = () => { const line = selected.get(input.dataset.documentName); line.name = input.value.trim(); renderItems(); });
    itemsBox.querySelectorAll('[data-document-remove]').forEach(button => button.onclick = () => { selected.delete(button.dataset.documentRemove); renderItems(); });
  };
  const renderResults = () => {
    const matches = find(search.value.trim());
    results.innerHTML = !search.value.trim() ? '<p class="small muted">Search your product catalogue to add an item.</p>' : matches.map(p => `<button type="button" class="search-result" data-document-add="${p.id}"><span><b>${esc(p.name)}</b><small>${esc(p.sku || p.code)}${p.stock === null ? '' : ` - ${p.stock} in stock`}</small></span><b>${money(p.price)}</b></button>`).join('') || '<p class="small muted">No matching product. Add it first in Products.</p>';
    results.querySelectorAll('[data-document-add]').forEach(button => button.onclick = () => { const id = button.dataset.documentAdd, product = products.find(p => p.id === id), line = selected.get(id); selected.set(id, line ? { ...line, qty: line.qty + 1 } : { qty: 1, price: product.price }); search.value = ''; renderResults(); renderItems(); search.focus(); });
  };
  search.oninput = renderResults;
  search.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); const first = find(search.value.trim())[0]; if (first) { const line = selected.get(first.id); selected.set(first.id, line ? { ...line, qty: line.qty + 1 } : { qty: 1, price: first.price }); search.value = ''; renderResults(); renderItems(); } } };
  renderResults(); renderItems();
  on('#add-custom-document-item', () => { selected.set('custom-' + uid(), { custom: true, name: '', qty: 1, price: 0 }); renderItems(); });
  onSubmit(m.querySelector('form'), async values => {
    const items = [...selected.entries()].map(([productId, line]) => line.custom ? ({ name: line.name, qty: line.qty, price: (line.price / 100).toFixed(2) }) : ({ productId, qty: line.qty, ...(canSetPrice ? { price: (line.price / 100).toFixed(2) } : {}) }));
    if (!items.length) throw new Error('Add at least one product or custom item');
    const transaction = await api('/api/txns', 'POST', { ...values, type, items, requestId: uid() });
    closeModal(); await go(type === 'sale' ? 'receipts' : 'open'); showDocument(transaction);
  });
}

/* ---------- products and QR labels ---------- */
async function viewProducts() {
  products = await api('/api/products');
  const canAdd = boss() || me.shop.managerCanAdd;
  $('main').innerHTML = `<div class="row between"><h1>Products</h1><div class="row">${products.length ? '<button id="export-products">Export CSV</button><button id="alllabels">Print all QR labels</button>' : ''}${canAdd ? '<button id="import-products">Import CSV</button><button class="primary" id="newp">Add product</button>' : ''}</div></div>
    <div class="grid">${products.map(p => `<div class="product">${picture(p)}<h3>${esc(p.name)}</h3><div class="price">${money(p.price)}</div><span class="small muted">${p.sku ? `SKU ${esc(p.sku)} · ` : ''}Code ${esc(p.code)}</span>${stockText(p)}
      <div class="row" style="margin-top:auto"><button data-edit="${p.id}">Edit</button><button data-qr="${p.id}">QR label</button>${lead() ? `<button data-history="${p.id}">Stock</button>` : ''}</div></div>`).join('') || '<p class="muted">No products yet.</p>'}</div>`;
  on('#newp', () => productForm());
  on('#import-products', importProducts);
  on('#export-products', exportProducts);
  on('[data-edit]', el => productForm(products.find(p => p.id === el.dataset.edit)));
  on('[data-qr]', el => labels([products.find(p => p.id === el.dataset.qr)]));
  on('[data-history]', el => inventoryHistory(products.find(p => p.id === el.dataset.history)));
  on('#alllabels', () => labels(products));
}
function exportProducts() {
  const cell = value => `"${String(value ?? '').replace(/"/g, '""')}"`;
  const rows = [['name', 'sku', 'price', 'costPrice', 'stock', 'minStock', 'category', 'brand', 'description', 'barcode'], ...products.map(p => [p.name, p.sku, (p.price / 100).toFixed(2), boss() ? ((p.costPrice || 0) / 100).toFixed(2) : '', p.stock ?? '', p.minStock ?? 5, p.category, p.brand, p.description, p.barcode])];
  Docs.download(new Blob(['\uFEFF' + rows.map(row => row.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }), 'mat-records-products.csv');
}
function importProducts() {
  const m = modal('Import products from CSV', `<p class="muted">Use columns: name, sku, price, costPrice, stock, minStock, category, brand, description, barcode. Every row is checked before anything is imported.</p><form><label>CSV file<input name="file" type="file" accept=".csv,text/csv" required></label><button class="primary" type="submit">Validate and import</button></form>`);
  onSubmit(m.querySelector('form'), async () => {
    const file = m.querySelector('[name=file]').files[0]; if (!file) throw new Error('Choose a CSV file');
    const textCsv = await file.text(); const lines = textCsv.replace(/^\uFEFF/, '').split(/\r?\n/).filter(line => line.trim());
    const parse = line => { const out=[]; let value='', quoted=false; for(let i=0;i<line.length;i++){const ch=line[i];if(ch==='"'){if(quoted&&line[i+1]==='"'){value+='"';i++;}else quoted=!quoted;}else if(ch===','&&!quoted){out.push(value.trim());value='';}else value+=ch;}out.push(value.trim());return out; };
    const headers = parse(lines.shift()).map(h => h.toLowerCase());
    if (!headers.includes('name') || !headers.includes('price')) throw new Error('CSV needs at least name and price columns');
    const rows = lines.map(line => { const values=parse(line), row={}; headers.forEach((h,i)=>row[h]=values[i] ?? ''); return row; });
    const result = await api('/api/products/import', 'POST', { rows }); closeModal(); await go('products'); toast(`${result.created.length} products imported`);
  });
}
function productForm(p) {
  const priceLocked = p && !boss() && !me.shop.managerCanPrice;
  const m = modal(p ? 'Edit product' : 'Add product', `<form>${field('Product name', 'name', 'required', p?.name)}
    <div class="two">${field(`Price (${esc(me.shop.currency)})${priceLocked ? ' · boss only' : ''}`, 'price', `type="number" step="0.01" min="0" required ${priceLocked ? 'readonly' : ''}`, p ? (p.price / 100).toFixed(2) : '')}
    ${field('Stock <span class="muted">(empty = do not count)</span>', 'stock', 'type="number" min="0" step="1"', p?.stock ?? '')}
    ${field('Category <span class="muted">(optional)</span>', 'category', '', p?.category)}${field('Maker\'s barcode <span class="muted">(optional)</span>', 'barcode', '', p?.barcode)}</div>
    <div class="two">${field('SKU <span class="muted">(optional)</span>', 'sku', '', p?.sku)}${field('Brand <span class="muted">(optional)</span>', 'brand', '', p?.brand)}${field('Low-stock alert at', 'minStock', 'type="number" min="0" step="1"', p?.minStock ?? 5)}${boss() ? field(`Cost price (${esc(me.shop.currency)})`, 'costPrice', 'type="number" step="0.01" min="0"', p ? ((p.costPrice || 0) / 100).toFixed(2) : '') : ''}</div>
    <label>Description <span class="muted">(optional)</span><textarea name="description" maxlength="500" rows="3">${esc(p?.description || '')}</textarea></label>
    ${photoField('Product photo')}${p?.photo ? '<label><input type="checkbox" name="removePhoto">Remove current photo</label>' : ''}
    <div class="row between"><button class="primary" type="submit">Save product</button>${p && boss() ? '<button type="button" class="danger" id="delp">Delete product</button>' : ''}</div></form>`);
  const photo = bindPhoto(m);
  onSubmit(m.querySelector('form'), async v => {
    await photo.busy;
    const saved = await api(p ? `/api/products/${p.id}` : '/api/products', p ? 'PUT' : 'POST', { ...v, removePhoto: !!v.removePhoto, photoData: photo.data });
    closeModal(); await go('products'); if (!p) labels([saved]); else toast('Product saved');
  });
  on('#delp', async () => { if (confirm(`Delete "${p.name}"? Past records stay.`)) { await api(`/api/products/${p.id}`, 'DELETE', {}); closeModal(); cart.delete(p.id); await go('products'); } }, m);
}
function labels(list) {
  const html = (p) => `<div class="label">${Docs.qrSvg(`${location.origin}/?product=${encodeURIComponent(p.code)}`)}<b>${esc(p.name)}</b><br>${money(p.price)}<br>${esc(p.code)}</div>`;
  const m = modal('QR labels', `<label>Copies of each label<input id="copies" type="number" min="1" max="100" value="1"></label>
    <p class="small muted">The price on a printed label does not update. Reprint the label after a price change. Scanning always shows the current price.</p>
    <div class="row"><button class="primary" id="printlabels">Print labels</button></div><div class="labels" style="margin-top:.8rem">${list.map(html).join('')}</div>`);
  on('#printlabels', () => {
    const n = Math.min(100, Math.max(1, Math.floor(+$('#copies').value) || 1));
    return printHtml(`<div class="labels">${list.map(p => html(p).repeat(n)).join('')}</div>`);
  }, m);
}

/* ---------- customer book and stock audit ---------- */
async function viewCredit() {
  const credits = await api('/api/credits');
  const today = me.today;
  $('main').innerHTML = `<div class="row between"><div><h1>Credit</h1><p class="muted">Record products taken on credit and follow up before payment dates.</p></div><button class="primary" id="newcredit">Record credit</button></div><div style="margin-top:1rem">${credits.map(c => { const paid = c.status === 'paid', late = !paid && c.due <= today; return `<div class="card"><div class="row between"><div>${c.customerPhotoData ? `<img class="thumb" src="${esc(c.customerPhotoData)}" alt="${esc(c.customer)}">` : ''}<div><b>${esc(c.no)} · ${esc(c.customer)}</b><div class="small muted">${esc(c.phone)} · ${esc(c.item)} · due ${esc(c.due)}</div></div></div><b>${money(c.amount)}</b></div><div class="row"><span class="badge ${late ? 'low' : ''}">${paid ? 'paid' : late ? 'payment due' : 'open'}</span>${boss() && !paid ? `<button data-paid-credit="${c.id}">Mark paid</button>` : ''}</div></div>`; }).join('') || '<div class="card"><p class="muted">No credit collections recorded yet.</p></div>'}</div>`;
  on('#newcredit', () => creditForm());
  on('[data-paid-credit]', async el => { const c = credits.find(x => x.id === el.dataset.paidCredit); if (confirm(`Mark ${c.no} as paid?`)) { await api(`/api/credits/${c.id}/settle`, 'POST', {}); await go('credit'); } });
}
function creditForm() {
  const m = modal('Record credit collection', `<p class="muted small">If no payment date is entered, the credit is due today.</p><form><div class="two">${field('Customer name', 'customer', 'required')}${field('Customer phone number', 'phone', 'type="tel" required')}${field('Product or item taken on credit', 'item', 'required')}${field('Credit amount', 'amount', 'type="number" min="0" step="0.01" required')}${field('Payment due date <span class="muted">(optional)</span>', 'due', 'type="date"')}</div>${photoField('Customer picture')}<button class="primary" type="submit">Save credit record</button></form>`);
  const photo = bindPhoto(m);
  onSubmit(m.querySelector('form'), async values => { await photo.busy; await api('/api/credits', 'POST', { ...values, customerPhotoData: photo.data }); closeModal(); await go('credit'); toast('Credit record saved. Due reminders are active while the app is open.'); });
}

/* ---------- day-to-day business operations ---------- */
async function viewExpenses() {
  const rows = await api('/api/expenses');
  $('main').innerHTML = `<div class="row between"><div><h1>Expenses</h1><p class="muted">Keep every business cost in one auditable record.</p></div><button class="primary" id="newexpense">Record expense</button></div><div style="margin-top:1rem">${rows.map(x => `<div class="card"><div class="row between"><div><b>${esc(x.category)}</b><div class="small muted">${esc(x.description)}${x.paidTo ? ` · paid to ${esc(x.paidTo)}` : ''} · ${esc(x.day)} · ${esc(x.by)}</div></div><div class="right"><b>${money(x.amount)}</b>${x.receiptData ? `<button data-expense-receipt="${x.id}">View receipt</button>` : ''}${boss() ? `<button class="danger" data-delete-expense="${x.id}">Delete</button>` : ''}</div></div></div>`).join('') || '<div class="card"><p class="muted">No expenses recorded yet.</p></div>'}</div>`;
  on('#newexpense', () => { const m = modal('Record expense', `<form><div class="two">${field('Amount', 'amount', 'type="number" min="0.01" step="0.01" required')}${field('Date', 'day', `type="date" value="${esc(me.today)}"`)}</div><div class="two">${field('Category', 'category', 'required placeholder="Rent, transport, supplies…"')}${field('Paid to <span class="muted">(optional)</span>', 'paidTo')}</div><label>Description<textarea name="description" required maxlength="240" rows="3"></textarea></label>${photoField('Receipt photo')}<button class="primary" type="submit">Save expense</button></form>`); const photo = bindPhoto(m); onSubmit(m.querySelector('form'), async v => { await photo.busy; await api('/api/expenses', 'POST', { ...v, receiptData: photo.data }); closeModal(); await go('expenses'); toast('Expense saved'); }); });
  on('[data-expense-receipt]', el => { const expense = rows.find(x => x.id === el.dataset.expenseReceipt); if (expense?.receiptData) modal(`Receipt: ${expense.category}`, `<img class="docimg" src="${esc(expense.receiptData)}" alt="Expense receipt">`); });
  on('[data-delete-expense]', el => { if (confirm('Delete this expense?')) run(async () => { await api(`/api/expenses/${el.dataset.deleteExpense}`, 'DELETE', {}); await go('expenses'); }); });
}
async function viewSuppliers() {
  const rows = await api('/api/suppliers');
  $('main').innerHTML = `<div class="row between"><div><h1>Suppliers</h1><p class="muted">Keep supplier contacts ready for reorders and price checks.</p></div><button class="primary" id="newsupplier">Add supplier</button></div><div style="margin-top:1rem">${rows.map(x => `<div class="card"><div class="row between"><div><b>${esc(x.name)}</b><div class="small muted">${esc(x.phone || x.email || 'No contact saved')}</div>${x.address ? `<div class="small muted">${esc(x.address)}</div>` : ''}</div><div class="row"><button data-edit-supplier="${x.id}">Edit</button>${boss() ? `<button class="danger" data-delete-supplier="${x.id}">Delete</button>` : ''}</div></div>${x.notes ? `<p class="small muted">${esc(x.notes)}</p>` : ''}</div>`).join('') || '<div class="card"><p class="muted">No suppliers added yet.</p></div>'}</div>`;
  const form = supplier => { const m = modal(supplier ? 'Edit supplier' : 'Add supplier', `<form>${field('Supplier name', 'name', 'required', supplier?.name)}<div class="two">${field('Phone', 'phone', 'type="tel"', supplier?.phone)}${field('Email', 'email', 'type="email"', supplier?.email)}</div>${field('Address', 'address', '', supplier?.address)}<label>Notes<textarea name="notes" maxlength="500" rows="3">${esc(supplier?.notes || '')}</textarea></label><button class="primary" type="submit">Save supplier</button></form>`); onSubmit(m.querySelector('form'), async v => { await api(supplier ? `/api/suppliers/${supplier.id}` : '/api/suppliers', supplier ? 'PUT' : 'POST', v); closeModal(); await go('suppliers'); toast('Supplier saved'); }); };
  on('#newsupplier', () => form()); on('[data-edit-supplier]', el => form(rows.find(x => x.id === el.dataset.editSupplier))); on('[data-delete-supplier]', el => { if (confirm('Delete this supplier?')) run(async () => { await api(`/api/suppliers/${el.dataset.deleteSupplier}`, 'DELETE', {}); await go('suppliers'); }); });
}
async function viewOperations() {
  const [orders, returns, deliveries, approvals, alerts, customers, productList] = await Promise.all([api('/api/purchase-orders'), api('/api/returns'), api('/api/deliveries'), api('/api/approvals'), api('/api/business-alerts'), api('/api/customers'), api('/api/products')]);
  const card = (title, body, button) => `<section class="card"><div class="row between"><h2>${title}</h2>${button || ''}</div>${body}</section>`;
  $('main').innerHTML = `<div class="row between"><div><h1>Operations</h1><p class="muted">Purchasing, returns, deliveries, approvals, loyalty, and business safeguards.</p></div></div><div class="dashboard-grid">${card('Purchase orders', orders.slice(0, 4).map(x => `<div class="line"><div class="grow"><b>${esc(x.no)}</b><div class="small muted">${esc(x.supplier)} · ${esc(x.status)}</div></div>${x.status !== 'received' ? `<button data-receive-po="${x.id}">Receive</button>` : ''}</div>`).join('') || '<p class="muted">No purchase orders.</p>', '<button id="new-po">New order</button>')}${card('Returns & refunds', returns.slice(0, 4).map(x => `<div class="line"><div><b>${esc(x.no)}</b><div class="small muted">${esc(x.saleNo)} · ${esc(x.reason || 'No reason')}</div></div></div>`).join('') || '<p class="muted">No returns recorded.</p>', '<button id="new-return">Record return</button>')}${card('Deliveries', deliveries.slice(0, 4).map(x => `<div class="line"><div class="grow"><b>${esc(x.customer)}</b><div class="small muted">${esc(x.item)} · ${esc(x.status)}</div></div><button data-delivery="${x.id}">Update</button></div>`).join('') || '<p class="muted">No delivery orders.</p>', '<button id="new-delivery">New delivery</button>')}${card('Boss approvals', approvals.slice(0, 4).map(x => `<div class="line"><div class="grow"><b>${esc(x.type)}</b><div class="small muted">${esc(x.by)} · ${esc(x.status)}</div></div>${boss() && x.status === 'pending' ? `<button data-approval="${x.id}">Decide</button>` : ''}</div>`).join('') || '<p class="muted">No approval requests.</p>', '<button id="new-approval">Request approval</button>')}${card('Customer loyalty & statements', customers.slice(0, 5).map(x => `<div class="line"><div class="grow"><b>${esc(x.name)}</b><div class="small muted">${x.loyaltyPoints || 0} loyalty points</div></div><button data-customer-ops="${x.id}">Open</button></div>`).join('') || '<p class="muted">Add customers to use loyalty and statements.</p>')}${card('Business alerts', `${alerts.lowStock.map(x => `<div class="small low">Low stock: ${esc(x.name)} (${x.stock})</div>`).join('') || '<div class="small muted">No low-stock alerts.</div>'}<div class="small muted">${alerts.openApprovals} approval request(s) waiting · Missing clock-out: ${esc(alerts.missingClockOut.join(', ') || 'none')}</div>`)}${boss() ? card('Staff performance', '<div id="staff-performance" class="muted small">Loading performance…</div>') : ''}</div>`;
  const productOptions = productList.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
  on('#new-po', () => { const m = modal('New purchase order', `<form>${field('Supplier', 'supplier', 'required')}<label>Product<select name="productId" required><option value="">Choose product</option>${productOptions}</select></label><div class="two">${field('Quantity', 'qty', 'type="number" min="1" step="1" required')}${field('Cost each <span class="muted">(optional)</span>', 'cost', 'type="number" min="0" step="0.01"')}</div><label>Note<textarea name="note" maxlength="300" rows="2"></textarea></label><button class="primary" type="submit">Create order</button></form>`); onSubmit(m.querySelector('form'), async v => { await api('/api/purchase-orders', 'POST', { ...v, items: [{ productId: v.productId, qty: v.qty, cost: v.cost }] }); closeModal(); await go('operations'); }); });
  on('[data-receive-po]', el => { const po = orders.find(x => x.id === el.dataset.receivePo); const m = modal(`Receive ${po.no}`, `<form>${po.items.map(i => field(`${esc(i.product)} (ordered ${i.qty}, received ${i.received})`, `r_${i.productId}`, `type="number" min="0" max="${i.qty - i.received}" step="1"`, i.qty - i.received)).join('')}<button class="primary" type="submit">Receive stock</button></form>`); onSubmit(m.querySelector('form'), async v => { const received = {}; po.items.forEach(i => received[i.productId] = v[`r_${i.productId}`]); await api(`/api/purchase-orders/${po.id}/receive`, 'POST', { received }); closeModal(); await go('operations'); }); });
  on('#new-return', async () => { const sales = (await api('/api/documents?type=sale')).filter(x => x.status === 'completed').slice(0, 40); if (!sales.length) return toast('There are no completed sales available for a return.'); const renderItems = sale => sale.items.map(i => field(`${esc(i.name)} (sold ${i.qty})`, `return_${i.productId}`, `type="number" min="0" max="${i.qty}" step="1"`, 0)).join(''); const m = modal('Record return or refund', `<form><label>Original sale<select name="saleId" id="return-sale">${sales.map(s => `<option value="${s.id}">${esc(s.no)} · ${esc(s.customer || 'Walk-in customer')} · ${money(s.total)}</option>`).join('')}</select></label><div id="return-lines">${renderItems(sales[0])}</div><label>Reason<textarea name="reason" maxlength="300" required rows="3"></textarea></label><p class="small muted">This returns the selected items to stock and keeps an audit record. Refund payment should be handled using your approved business process.</p><button class="primary" type="submit">Record return</button></form>`); const salePicker = $('#return-sale', m); const lines = $('#return-lines', m); salePicker.onchange = () => { lines.innerHTML = renderItems(sales.find(s => s.id === salePicker.value)); }; onSubmit(m.querySelector('form'), async v => { const sale = sales.find(s => s.id === v.saleId); const items = sale.items.map(i => ({ productId: i.productId, qty: Number(v[`return_${i.productId}`] || 0) })).filter(i => i.qty > 0); await api('/api/returns', 'POST', { saleId: v.saleId, reason: v.reason, items }); closeModal(); await go('operations'); toast('Return recorded and stock updated.'); }); });
  on('#new-delivery', () => { const m = modal('New delivery', `<form>${field('Customer', 'customer', 'required')}${field('Phone', 'phone', 'required type="tel"')}${field('Delivery address', 'address', 'required')}${field('Item/order', 'item', 'required')}${field('Delivery fee', 'fee', 'type="number" min="0" step="0.01"', '0')}<button class="primary" type="submit">Save delivery</button></form>`); onSubmit(m.querySelector('form'), async v => { await api('/api/deliveries', 'POST', v); closeModal(); await go('operations'); }); });
  on('[data-delivery]', el => { const d = deliveries.find(x => x.id === el.dataset.delivery); const m = modal(`Update ${d.no}`, `<form><label>Status<select name="status">${['new','out-for-delivery','delivered','cancelled'].map(x => `<option ${x === d.status ? 'selected' : ''}>${x}</option>`).join('')}</select></label><button class="primary" type="submit">Save status</button></form>`); onSubmit(m.querySelector('form'), async v => { await api(`/api/deliveries/${d.id}/status`, 'POST', v); closeModal(); await go('operations'); }); });
  on('#new-approval', () => { const m = modal('Request boss approval', `<form>${field('Approval type', 'type', 'required placeholder="Discount, refund, expense…"')}${field('Amount <span class="muted">(optional)</span>', 'amount', 'type="number" min="0" step="0.01"')}<label>Reason<textarea name="reason" required maxlength="400" rows="3"></textarea></label><button class="primary" type="submit">Send request</button></form>`); onSubmit(m.querySelector('form'), async v => { await api('/api/approvals', 'POST', v); closeModal(); await go('operations'); }); });
  on('[data-approval]', el => { const a = approvals.find(x => x.id === el.dataset.approval); const m = modal(`Decide: ${a.type}`, `<form><label>Decision<select name="status"><option value="approved">Approve</option><option value="declined">Decline</option></select></label><label>Note<textarea name="note" maxlength="300" rows="3"></textarea></label><button class="primary" type="submit">Save decision</button></form>`); onSubmit(m.querySelector('form'), async v => { await api(`/api/approvals/${a.id}/decide`, 'POST', v); closeModal(); await go('operations'); }); });
  on('[data-customer-ops]', el => { const c = customers.find(x => x.id === el.dataset.customerOps); const m = modal(c.name, `<p class="muted">Loyalty points: <b>${c.loyaltyPoints || 0}</b></p><div class="row"><button id="points">Adjust points</button><button id="statement">Customer statement</button></div>`); on('#points', () => { const p = modal(`Loyalty: ${c.name}`, `<form>${field('Points to add or remove', 'points', 'type="number" step="1" required')}<button class="primary" type="submit">Save points</button></form>`); onSubmit(p.querySelector('form'), async v => { await api(`/api/customers/${c.id}/loyalty`, 'POST', v); closeModal(); await go('operations'); }); }, m); on('#statement', async () => { const s = await api(`/api/customers/${c.id}/statement`); printHtml(`<main style="font-family:Arial;max-width:760px;margin:auto"><h1>${esc(me.shop.name)} — Customer statement</h1><h2>${esc(s.customer.name)}</h2><p>Sales total: ${esc(Docs.fmt(me.shop, s.totalSales))}<br>Outstanding credit: ${esc(Docs.fmt(me.shop, s.outstanding))}</p><h2>Credit records</h2><ul>${s.credits.map(x => `<li>${esc(x.no)} — ${esc(x.item)} — ${esc(Docs.fmt(me.shop, x.amount))} — ${esc(x.status)}</li>`).join('') || '<li>None</li>'}</ul></main>`); }, m); });
  if (boss()) { const perf = await api('/api/staff-performance'); const target = $('#staff-performance'); if (target) target.innerHTML = perf.map(x => `<div>${esc(x.name)} (${esc(x.role)}): ${x.sales} sales · ${money(x.total)} · ${x.shifts} shifts</div>`).join('') || 'No staff activity yet.'; }
}
async function viewAttendance() {
  const rows = await api('/api/attendance'); const mine = rows.find(x => x.userId === me.user.id && !x.clockOut);
  const time = value => value ? new Date(value).toLocaleString() : 'Still clocked in';
  $('main').innerHTML = `<div class="row between"><div><h1>Attendance</h1><p class="muted">Clock in before work and clock out when your shift ends.</p></div><button class="primary" id="attendance-action">${mine ? 'Clock out' : 'Clock in'}</button></div><div style="margin-top:1rem">${rows.map(x => `<div class="card"><b>${esc(x.user)}</b><div class="small muted">${esc(x.role)} · ${esc(x.day)} · In: ${esc(time(x.clockIn))} · Out: ${esc(time(x.clockOut))}</div></div>`).join('') || '<div class="card"><p class="muted">No attendance records yet.</p></div>'}</div>`;
  on('#attendance-action', async () => { await api(mine ? '/api/attendance/clock-out' : '/api/attendance/clock-in', 'POST', {}); await go('attendance'); toast(mine ? 'Clocked out' : 'Clocked in'); });
}
async function viewCash() {
  const rows = boss() ? await api('/api/cash-counts') : [];
  $('main').innerHTML = `<div class="row between"><div><h1>Daily cash count</h1><p class="muted">Enter counted cash. The system compares it with completed cash sales.</p></div><button class="primary" id="newcash">Count cash</button></div><div style="margin-top:1rem">${boss() ? rows.map(x => `<div class="card"><div class="row between"><div><b>${esc(x.day)}</b><div class="small muted">Counted by ${esc(x.by)}${x.notes ? ` · ${esc(x.notes)}` : ''}</div></div><div class="right"><b>${money(x.actual)}</b><span class="small ${x.difference ? 'low' : 'muted'}">Expected ${money(x.expected)} · Difference ${money(Math.abs(x.difference))}${x.difference < 0 ? ' short' : x.difference > 0 ? ' over' : ''}</span></div></div></div>`).join('') || '<div class="card"><p class="muted">Only the boss can view all cash counts.</p></div>' : '<div class="card"><p class="muted">Your count is saved for the boss to compare with sales.</p></div>'}</div>`;
  on('#newcash', () => { const m = modal('Count cash', `<form><div class="two">${field('Counted cash', 'actual', 'type="number" min="0" step="0.01" required')}${field('Business day', 'day', `type="date" value="${esc(me.today)}"`)}</div><label>Note <span class="muted">(optional)</span><textarea name="notes" maxlength="300" rows="3"></textarea></label><button class="primary" type="submit">Save count</button></form>`); onSubmit(m.querySelector('form'), async v => { await api('/api/cash-counts', 'POST', v); closeModal(); await go('cash'); toast('Cash count saved'); }); });
}
async function viewLosses() {
  const [rows, productList] = await Promise.all([api('/api/losses'), api('/api/products')]);
  $('main').innerHTML = `<div class="row between"><div><h1>Loss & damage</h1><p class="muted">Record damaged, expired, missing, or broken stock. Stock is adjusted immediately.</p></div><button class="primary" id="newloss">Record loss</button></div><div style="margin-top:1rem">${rows.map(x => `<div class="card"><div class="row between"><div><b>${esc(x.product)}</b><div class="small muted">${x.qty} units · ${esc(x.reason)} · ${esc(x.by)}</div>${x.note ? `<div class="small muted">${esc(x.note)}</div>` : ''}</div><span class="badge low">Stock adjusted</span></div></div>`).join('') || '<div class="card"><p class="muted">No losses or damage recorded.</p></div>'}</div>`;
  on('#newloss', () => { const options = productList.filter(p => p.stock === null || p.stock > 0).map(p => `<option value="${p.id}">${esc(p.name)}${p.stock === null ? '' : ` (${p.stock} left)`}</option>`).join(''); const m = modal('Record loss or damage', `<form><label>Product<select name="productId" required><option value="">Choose product</option>${options}</select></label><div class="two">${field('Quantity', 'qty', 'type="number" min="1" step="1" required')}${field('Reason', 'reason', 'required placeholder="Damaged, expired, missing…"')}</div><label>Note <span class="muted">(optional)</span><textarea name="note" maxlength="300" rows="3"></textarea></label><button class="primary" type="submit">Adjust stock</button></form>`); onSubmit(m.querySelector('form'), async v => { await api('/api/losses', 'POST', v); closeModal(); await go('losses'); toast('Loss saved and stock adjusted'); }); });
}
async function viewProfit() {
  const today = me.today; const render = async (from = today, to = today) => { const d = await api(`/api/profit?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`); const quality = d.complete ? 'Complete cost data for this period.' : `${d.missingCostLines} sale line${d.missingCostLines === 1 ? '' : 's'} have no cost price, so this is not final profit.`; $('main').innerHTML = `<div class="row between"><div><h1>Profit</h1><p class="muted">Boss-only financial report from completed sales, sale-time costs, and recorded expenses.</p></div></div><form id="profit-range" class="row" style="margin:1rem 0">${field('From', 'from', `type="date" value="${esc(d.from)}"`)}${field('To', 'to', `type="date" value="${esc(d.to)}"`)}<button class="primary" type="submit">View</button></form><div class="stats">${stat('Sales before tax', money(d.netSales), `${d.itemCount} sale lines`)}${stat('Tax collected', money(d.tax), 'Not counted as profit')}${stat('Product cost', money(d.costs), `${d.costedLines} line${d.costedLines === 1 ? '' : 's'} costed`)}${stat('Expenses', money(d.expenses), 'Recorded business expenses')}${stat(d.complete ? 'Net profit' : 'Partial net estimate', money(d.netProfit), quality)}</div><div class="card"><p class="small muted">Cost prices are saved on each new sale, so later product edits do not change future reports. Older sales without a saved cost use the current product cost only when available. Add a positive cost price to every product and record all expenses to complete this report. Unpaid invoices, credit collections, owner withdrawals, and tax are not treated as profit.</p></div>`; onSubmit($('#profit-range'), v => render(v.from, v.to)); }; await render();
}
async function viewProfitFixed() {
  const render = async (from = me.today, to = me.today) => {
    const d = await api(`/api/profit?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    const status = d.complete ? '<span class="badge status-open">Profit calculation complete</span>' : `<span class="badge low">Cost prices missing on ${d.missingCostLines} sold line${d.missingCostLines === 1 ? '' : 's'}</span>`;
    $('main').innerHTML = `<div class="row between"><div><h1>Profit</h1><p class="muted">A clear boss-only report: sales before tax minus product cost and recorded expenses.</p></div>${status}</div><form id="profit-fixed-range" class="card row" style="margin:1rem 0">${field('From', 'from', `type="date" value="${esc(d.from)}"`)}${field('To', 'to', `type="date" value="${esc(d.to)}"`)}<button class="primary" type="submit">Update report</button></form><div class="stats">${stat('Sales before tax', money(d.netSales), `${d.itemCount} product line${d.itemCount === 1 ? '' : 's'} sold`)}${stat('Tax collected', money(d.tax), 'Kept outside profit')}${stat('Product cost', money(d.costs), `${d.costedLines} lines have a cost`)}${stat('Expenses', money(d.expenses), 'Recorded in Expenses')}${stat(d.complete ? 'Net profit' : 'Known net profit', money(d.netProfit), d.complete ? 'Complete for this date range' : 'This is not final until missing costs are added')}</div>${d.complete ? '<div class="card"><p class="muted">All sold lines have a product cost. This is the complete operating profit for the selected period.</p></div>' : `<div class="card"><h2>Action needed: add product costs</h2><p class="muted">Profit cannot be exact until every sold product has a positive cost price. Missing: ${esc(d.missingProducts.join(', ') || 'custom item')}</p><p><button id="fix-costs" class="primary">Open products and add costs</button></p></div>`}<div class="card"><p class="small muted">Completed sales are counted. Tax is excluded from profit. Credit collections, unpaid invoices, owner withdrawals, and unrecorded supplier costs are not treated as profit.</p></div>`;
    onSubmit($('#profit-fixed-range'), v => render(v.from, v.to)); on('#fix-costs', () => go('products'));
  };
  await render();
}
function mailboxTone() {
  try { const audio = new (window.AudioContext || window.webkitAudioContext)(), oscillator = audio.createOscillator(), gain = audio.createGain(); oscillator.frequency.setValueAtTime(880, audio.currentTime); oscillator.frequency.setValueAtTime(660, audio.currentTime + .2); gain.gain.setValueAtTime(.12, audio.currentTime); gain.gain.exponentialRampToValueAtTime(.001, audio.currentTime + .55); oscillator.connect(gain).connect(audio.destination); oscillator.start(); oscillator.stop(audio.currentTime + .56); } catch {}
}
function stopMailboxAlarm() { if (mailAlarmTimer) clearInterval(mailAlarmTimer); mailAlarmTimer = null; document.querySelector('#mail-alert')?.remove(); }
async function openMailboxMessage(message) {
  stopMailboxAlarm();
  if (message.unread) await api(`/api/mailbox/${message.id}/read`, 'POST', {});
  const target = message.recipientName ? `Direct message to ${message.recipientName}` : message.target === 'all' ? 'Announcement to everyone' : `Announcement to ${message.target}s`;
  modal(message.subject, `<p class="small muted">${esc(target)} · From ${esc(message.by)} · ${new Date(message.at).toLocaleString()}</p><div class="card" style="white-space:pre-wrap">${esc(message.message)}</div>`);
}
function showMailboxAlarm(messages) {
  if (document.querySelector('#mail-alert') || modalOpen()) return;
  const first = messages[0]; const alarm = document.createElement('section'); alarm.id = 'mail-alert'; alarm.setAttribute('role', 'alertdialog'); alarm.setAttribute('aria-modal', 'true');
  alarm.style.cssText = 'position:fixed;inset:0;z-index:10000;display:grid;place-items:center;padding:1.2rem;background:rgba(9,25,55,.96);color:#fff;text-align:center';
  alarm.innerHTML = `<div style="max-width:540px"><p style="font-size:3rem;margin:0">✉</p><h1>New mailbox message</h1><p>You have ${messages.length} unread message${messages.length === 1 ? '' : 's'}.</p><div style="padding:1rem;background:#fff;color:#111;border-radius:12px;text-align:left"><b>${esc(first.subject)}</b><p>${esc(first.by)} sent you a ${first.recipientName ? 'direct message' : 'business announcement'}.</p></div><div style="margin-top:1rem"><button class="primary" id="open-mail-alert">Open mailbox</button></div></div>`;
  document.body.appendChild(alarm); mailboxTone(); mailAlarmTimer = setInterval(mailboxTone, 2600);
  $('#open-mail-alert').onclick = async () => { stopMailboxAlarm(); await go('mailbox'); };
}
async function checkMailbox() {
  if (!me || !navigator.onLine || document.hidden || modalOpen()) return;
  try { const unread = await api('/api/mailbox?unread=1'); const key = unread.map(x => x.id).join(','); if (key && key !== lastMailAlert) { lastMailAlert = key; showMailboxAlarm(unread); } if (!key) lastMailAlert = ''; } catch {}
}
async function checkStoreHealth() {
  if (!me || !boss() || !navigator.onLine || Date.now() - lastHealthCheck < 10 * 60e3) return;
  lastHealthCheck = Date.now();
  try { await api('/api/ai/monitor', 'POST', {}); await checkMailbox(); } catch {}
}
function speakAi(text) {
  if (!('speechSynthesis' in window)) return toast('Voice playback is not available in this browser.', true);
  try { speechSynthesis.cancel(); const speech = new SpeechSynthesisUtterance(text); speech.rate = .92; speech.pitch = 1; speechSynthesis.speak(speech); } catch { toast('Voice playback could not start.', true); }
}
function listenForAi(textarea, button) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) throw new Error('Voice input is not supported in this browser. Use Chrome or another browser with speech recognition enabled.');
  const recognition = new Recognition(); recognition.lang = navigator.language || 'en-US'; recognition.interimResults = true; recognition.continuous = false;
  button.textContent = 'Listening…'; button.disabled = true;
  recognition.onresult = e => { textarea.value = Array.from(e.results).map(r => r[0].transcript).join(' '); };
  recognition.onerror = () => toast('Voice input could not hear you. Check microphone permission and try again.', true);
  recognition.onend = () => { button.textContent = '🎤 Speak'; button.disabled = false; textarea.focus(); };
  recognition.start();
}
async function viewAi() {
  const status = await api('/api/ai/status'); const history = [];
  const render = () => { $('main').innerHTML = `<section style="max-width:900px;margin:auto"><div style="background:linear-gradient(135deg,#123cce,#08bde8);color:#fff;border-radius:20px 20px 0 0;padding:1.3rem"><div class="row between"><div><p class="eyebrow" style="color:#dff8ff">MAT RECORDS</p><h1 style="margin:0">Business Boss AI</h1><p style="margin:.35rem 0 0">Your store-aware business assistant</p></div><div style="font-size:2.5rem">✦</div></div></div><div class="card" style="margin:0;border-radius:0 0 20px 20px;min-height:380px"><p class="small muted">${status.configured ? `Connected to ${esc(status.provider)}. Store answers follow your ${esc(me.user.role)} permissions.` : 'AI setup is not complete. Add NVIDIA_API_KEY on the server to enable live answers.'}</p><div id="ai-chat" style="display:grid;gap:.7rem;margin:1rem 0">${history.length ? history.map((x, i) => `<div style="justify-self:${x.who === 'you' ? 'end' : 'start'};max-width:82%;padding:.8rem 1rem;border-radius:16px;background:${x.who === 'you' ? '#1167ed' : '#eef3fb'};color:${x.who === 'you' ? '#fff' : '#112'};white-space:pre-wrap">${esc(x.text)}${x.who === 'ai' ? `<div><button class="link" data-speak-ai="${i}">🔊 Listen</button></div>` : ''}</div>`).join('') : '<div style="padding:1rem;background:#eef3fb;border-radius:16px"><b>Hello — I am Business Boss AI.</b><br>Ask about products, stock, sales process, customer service, or business growth.</div>'}</div><form id="ai-form" class="row" style="align-items:end"><label class="grow">Ask Business Boss AI<textarea name="question" required maxlength="1600" rows="3" placeholder="For example: Which products should I reorder, and how can I improve sales?"></textarea></label><button type="button" id="ai-mic">🎤 Speak</button><button class="primary" type="submit">Send</button></form>${boss() ? '<p><button id="store-health">Check store health and report</button></p>' : '<p><button id="askboss">Send a question to the boss</button></p>'}</div></section>`; onSubmit($('#ai-form'), async v => { history.push({ who: 'you', text: v.question }); render(); const box = $('#ai-chat'); box.lastElementChild?.scrollIntoView({ block: 'nearest' }); const result = await api('/api/ai/assistant', 'POST', { question: v.question }); history.push({ who: 'ai', text: result.answer }); render(); }); on('[data-speak-ai]', el => speakAi(history[Number(el.dataset.speakAi)]?.text || '')); on('#ai-mic', el => listenForAi($('#ai-form textarea'), el)); on('#store-health', async () => { const report = await api('/api/ai/monitor', 'POST', {}); history.push({ who: 'ai', text: `${report.summary}\n\n${report.findings.map(x => `${x.title}: ${x.detail}`).join('\n\n') || 'No high-priority issues found.'}` }); render(); }); on('#askboss', () => { const m = modal('Question for the boss', `<form>${field('Subject', 'subject', 'required maxlength="120"')}<label>Message<textarea name="message" required maxlength="1200" rows="5"></textarea></label><button class="primary" type="submit">Send to boss</button></form>`); onSubmit(m.querySelector('form'), async v => { await api('/api/mailbox/to-boss', 'POST', v); closeModal(); toast('Your question was sent to the boss mailbox.'); }); }); };
  render();
}
async function viewAiEnhanced() {
  const status = await api('/api/ai/status');
  const history = [];
  const quick = [
    ['Sales plan', 'Give me three practical ideas to improve sales today using the store information you can see.'],
    ['Stock advisor', 'Which products need attention and what should I do about stock?'],
    ['Customer service', 'Give me a short customer-service script for helping a customer choose a product.'],
    ['Staff help', 'Explain the safest steps for recording a sale, receipt, or credit in this store.']
  ];
  const ask = async question => {
    history.push({ who: 'you', text: question }); render();
    const result = await api('/api/ai/assistant', 'POST', { question, history: history.slice(0, -1).slice(-8).map(x => ({ role: x.who === 'ai' ? 'assistant' : 'user', content: x.text })) });
    history.push({ who: 'ai', text: result.answer, provider: result.ai }); render();
  };
  const briefingDocument = async () => {
    const b = await api('/api/ai/briefing');
    const rows = (title, values) => `<h2>${esc(title)}</h2>${values.length ? `<ul>${values.map(x => `<li>${esc(x)}</li>`).join('')}</ul>` : '<p>None.</p>'}`;
    const html = `<main style="font-family:Arial,sans-serif;max-width:760px;margin:auto"><h1>${esc(me.shop.name)} — Daily Business Briefing</h1><p>Prepared ${esc(new Date().toLocaleString())} for ${esc(b.day)}</p><hr><h2>Today’s performance</h2><p>Completed sales: ${b.sales}<br>Items sold: ${b.items}<br>Sales total: ${esc(Docs.fmt(me.shop, b.revenue))}<br>Tax collected: ${esc(Docs.fmt(me.shop, b.tax))}<br>Recorded expenses: ${esc(Docs.fmt(me.shop, b.expenses))}</p>${rows('Low stock', b.lowStock.map(x => `${x.name}: ${x.stock} left`))}${rows('Overdue credit', b.overdue.map(x => `${x.no}: ${x.customer} — ${x.item} — ${Docs.fmt(me.shop, x.amount)} due ${x.due}`))}${rows('Store health', b.health.findings.map(x => `${x.title}: ${x.detail}`))}<p><small>Prepared from MAT Records data. Review business records before making financial or legal decisions.</small></p></main>`;
    printHtml(html);
  };
  const render = () => {
    const messages = history.length ? history.map((x, i) => `<article style="justify-self:${x.who === 'you' ? 'end' : 'start'};max-width:86%;padding:.85rem 1rem;border-radius:16px;background:${x.who === 'you' ? '#1268ee' : '#eef3fb'};color:${x.who === 'you' ? '#fff' : '#112'};white-space:pre-wrap">${esc(x.text)}${x.who === 'ai' ? `<div><button class="link" data-ai-listen="${i}">Listen</button></div>` : ''}</article>`).join('') : '<article style="padding:1rem;background:#eef3fb;border-radius:16px"><b>Hello — I am Business Boss AI.</b><br>I can explain products, stock, sales, customer service, store workflows, and general business strategy.</article>';
    $('main').innerHTML = `<section style="max-width:920px;margin:auto"><div style="background:linear-gradient(135deg,#123cce,#08bde8);color:#fff;border-radius:20px 20px 0 0;padding:1.3rem"><div class="row between"><div><p class="eyebrow" style="color:#dff8ff">MAT RECORDS</p><h1 style="margin:0">Business Boss AI</h1><p style="margin:.35rem 0 0">Store-aware guidance, voice support, and operational insight.</p></div><div style="font-size:2.5rem">AI</div></div></div><div class="card" style="margin:0;border-radius:0 0 20px 20px;min-height:420px"><p class="small muted">${status.configured ? `Live AI connected to ${esc(status.provider)}. Answers are limited to your ${esc(me.user.role)} access.` : 'Live AI is not configured. Store facts and guided actions are still available.'}</p><div class="row" style="flex-wrap:wrap;margin:.8rem 0">${quick.map((q, i) => `<button data-ai-quick="${i}">${esc(q[0])}</button>`).join('')}${boss() ? '<button id="ai-health">Store health</button><button id="ai-briefing">Print daily briefing</button>' : ''}</div><div id="ai-chat" style="display:grid;gap:.7rem;margin:1rem 0">${messages}</div><form id="ai-enhanced-form" class="row" style="align-items:end"><label class="grow">Ask Business Boss AI<textarea name="question" required maxlength="1600" rows="3" placeholder="Ask in writing or use Speak…"></textarea></label><button type="button" id="ai-enhanced-mic">Speak</button><button class="primary" type="submit">Send</button></form>${!boss() ? '<p><button id="ai-enhanced-boss">Send a question to the boss</button></p>' : '<p class="small muted">Business AI is advisory. Financial, tax, legal, and disciplinary decisions must be reviewed by the boss.</p>'}</div></section>`;
    onSubmit($('#ai-enhanced-form'), v => ask(v.question));
    on('[data-ai-quick]', el => ask(quick[Number(el.dataset.aiQuick)][1]));
    on('[data-ai-listen]', el => speakAi(history[Number(el.dataset.aiListen)]?.text || ''));
    on('#ai-enhanced-mic', el => listenForAi($('#ai-enhanced-form textarea'), el));
    on('#ai-health', async () => { const report = await api('/api/ai/monitor', 'POST', {}); history.push({ who: 'ai', text: `${report.summary}\n\n${report.findings.map(x => `${x.title}: ${x.detail}`).join('\n\n') || 'No high-priority issues found.'}` }); render(); });
    on('#ai-briefing', briefingDocument);
    on('#ai-enhanced-boss', () => { const m = modal('Question for the boss', `<form>${field('Subject', 'subject', 'required maxlength="120"')}<label>Message<textarea name="message" required maxlength="1200" rows="5"></textarea></label><button class="primary" type="submit">Send to boss</button></form>`); onSubmit(m.querySelector('form'), async v => { await api('/api/mailbox/to-boss', 'POST', v); closeModal(); toast('Your question was sent to the boss mailbox.'); }); });
  };
  render();
}
async function viewMailbox() {
  const rows = await api('/api/mailbox'); const staff = boss() ? await api('/api/staff') : [];
  $('main').innerHTML = `<div class="row between"><div><h1>Mailbox</h1><p class="muted">${boss() ? 'Send a direct message to one person or an announcement to a team.' : 'Read business messages and announcements.'}</p></div>${boss() ? '<button class="primary" id="composemail">Compose message</button>' : ''}</div><div style="margin-top:1rem">${rows.map(x => `<div class="card"><div class="row between"><div><b>${x.unread ? '● ' : ''}${esc(x.subject)}</b><div class="small muted">${esc(x.by)} · ${new Date(x.at).toLocaleString()} · ${esc(x.recipientName ? `Direct: ${x.recipientName}` : x.target === 'all' ? 'Announcement: everyone' : `Announcement: ${x.target}s`)}</div><div>${esc(x.message).slice(0, 180)}${x.message.length > 180 ? '…' : ''}</div></div><div class="row"><button data-open-mail="${x.id}">${x.unread ? 'Read' : 'Open'}</button>${boss() ? `<button class="danger" data-delete-mail="${x.id}">Delete</button>` : ''}</div></div></div>`).join('') || '<div class="card"><p class="muted">Your mailbox is empty.</p></div>'}</div>`;
  on('[data-open-mail]', el => openMailboxMessage(rows.find(x => x.id === el.dataset.openMail)));
  on('[data-delete-mail]', el => { if (confirm('Delete this message for the whole business?')) run(async () => { await api(`/api/mailbox/${el.dataset.deleteMail}`, 'DELETE', {}); await go('mailbox'); }); });
  on('#composemail', () => { const recipients = staff.map(x => `<option value="${x.id}">${esc(x.name)} (${esc(x.role)})</option>`).join(''); const m = modal('Compose message', `<form><label>Delivery<select name="delivery" id="mail-delivery"><option value="announcement">Announcement</option><option value="direct">Direct message to one staff member</option></select></label><label id="announcement-target">Announcement audience<select name="target"><option value="all">Everyone</option><option value="manager">Managers</option><option value="worker">Workers</option></select></label><label id="direct-recipient" hidden>Staff member<select name="recipientId"><option value="">Choose staff member</option>${recipients}</select></label>${field('Subject', 'subject', 'required maxlength="120"')}<label>Message<textarea name="message" required maxlength="1200" rows="6"></textarea></label><button class="primary" type="submit">Send message</button></form>`); const delivery = m.querySelector('#mail-delivery'); delivery.onchange = () => { m.querySelector('#announcement-target').hidden = delivery.value === 'direct'; m.querySelector('#direct-recipient').hidden = delivery.value !== 'direct'; }; onSubmit(m.querySelector('form'), async v => { if (v.delivery === 'direct') v.target = ''; else v.recipientId = ''; await api('/api/mailbox', 'POST', v); closeModal(); await go('mailbox'); toast('Message sent'); }); });
}
async function viewNotices() {
  const rows = await api('/api/notices'); $('main').innerHTML = `<div class="row between"><div><h1>Team notices</h1><p class="muted">${boss() ? 'Send operational messages to everyone, managers, or workers.' : 'Messages from your business owner.'}</p></div>${boss() ? '<button class="primary" id="newnotice">Send notice</button>' : ''}</div><div style="margin-top:1rem">${rows.map(x => `<div class="card"><div class="row between"><div><b>${esc(x.target === 'all' ? 'Everyone' : x.target)}</b><div>${esc(x.message)}</div><div class="small muted">From ${esc(x.by)} · ${new Date(x.at).toLocaleString()}</div></div>${boss() ? `<button class="danger" data-delete-notice="${x.id}">Delete</button>` : ''}</div></div>`).join('') || '<div class="card"><p class="muted">No team notices yet.</p></div>'}</div>`; on('#newnotice', () => { const m = modal('Send team notice', `<form><label>Send to<select name="target"><option value="all">Everyone</option><option value="manager">Managers</option><option value="worker">Workers</option></select></label><label>Message<textarea name="message" required maxlength="800" rows="5"></textarea></label><button class="primary" type="submit">Send notice</button></form>`); onSubmit(m.querySelector('form'), async v => { await api('/api/notices', 'POST', v); closeModal(); await go('notices'); toast('Team notice sent'); }); }); on('[data-delete-notice]', el => { if (confirm('Delete this notice?')) run(async () => { await api(`/api/notices/${el.dataset.deleteNotice}`, 'DELETE', {}); await go('notices'); }); });
}
async function viewAgreements() {
  const agreements = await api('/api/agreements');
  const today = me.today;
  $('main').innerHTML = `<div class="row between"><div><h1>Credit agreements</h1><p class="muted">AI drafts are review-required and are not legal advice.</p></div><button class="primary" id="newagreement">Create agreement</button></div><div style="margin-top:1rem">${agreements.map(a => { const met = a.status === 'met'; const late = !met && a.due <= today; return `<div class="card"><div class="row between"><div><b>${esc(a.no)}</b><div class="small muted">${esc(a.customer)} · ${esc(a.item)} · due ${esc(a.due)}</div></div><b>${money(a.amount)}</b></div><div class="row"><button data-agreement="${a.id}">Open / print / download</button><span class="badge ${late ? 'low' : ''}">${met ? 'agreement met' : late ? 'payment due' : 'open'}</span>${a.signatureData ? '<span class="badge">signature saved</span>' : ''}${boss() && !met ? `<button data-met-agreement="${a.id}">Mark met</button>` : ''}${boss() ? `<button class="danger" data-delete-agreement="${a.id}">Delete</button>` : ''}</div></div>`; }).join('') || '<div class="card"><p class="muted">No credit agreements yet.</p></div>'}</div>`;
  on('[data-agreement]', async el => { const a = agreements.find(x => x.id === el.dataset.agreement); await openAgreementDocument(a); });
  on('[data-met-agreement]', async el => { const a = agreements.find(x => x.id === el.dataset.metAgreement); if (confirm(`Mark ${a.no} as fully met?`)) { await api(`/api/agreements/${a.id}/settle`, 'POST', {}); await go('agreements'); } });
  on('[data-delete-agreement]', async el => { const a = agreements.find(x => x.id === el.dataset.deleteAgreement); if (confirm(`Delete ${a.no}? This cannot be undone.`)) { await api(`/api/agreements/${a.id}`, 'DELETE', {}); await go('agreements'); } });
  on('#newagreement', () => agreementForm());
}
function documentImage(source) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image); image.onerror = () => reject(new Error('The saved signature image could not be loaded.'));
    image.src = source;
  });
}
async function openAgreementDocument(agreement, signatureData = '') {
  let signatureImage = null;
  if (signatureData || agreement.signatureData || agreement.signatureUrl) {
    try { signatureImage = await documentImage(signatureData || agreement.signatureData || agreement.signatureUrl); }
    catch (error) { toast(error.message, true); }
  }
  docModal(agreement.no, Docs.agreement(me.shop, agreement, signatureImage), `${me.shop.name}-${agreement.no}`.replace(/[^\w-]+/g, '_'));
}
function agreementForm() {
  const m = modal('Create credit agreement', `<p class="muted small">Generate a formal agreement, review it carefully, then let the customer sign. This is a professional drafting assistant, not a substitute for advice from a qualified local lawyer.</p><p class="small muted" id="aistatus">Checking secure AI connection…</p><form><div class="two">${field('Customer name', 'customer', 'required')}${field('Item or service on credit', 'item', 'required')}${field('Credit amount', 'amount', 'type="number" min="0" step="0.01" required')}${field('Payment due date', 'due', 'type="date" required')}</div>${field('Extra agreed details <span class="muted">(optional)</span>', 'notes')}<button type="button" id="draftagreement">Generate professional agreement</button><label>Agreement terms for review<textarea name="terms" rows="14" required placeholder="Generate the professional agreement, then review and edit it before signing."></textarea></label><button type="button" id="signcustomer">Customer signature</button><p class="small muted" id="signaturestate">Customer signature is required before saving.</p><button class="primary" type="submit">Save signed agreement</button></form>`);
  let signatureData = '';
  api('/api/agreements/ai-status').then(status => { const target = m.querySelector('#aistatus'); if (target) target.textContent = status.configured ? `Professional agreement drafting is ready (${status.model}). Every draft needs your review before signing.` : 'AI setup needed: add a new NVIDIA_API_KEY to the server environment, then restart the server.'; }).catch(() => { const target = m.querySelector('#aistatus'); if (target) target.textContent = 'AI status is unavailable while offline.'; });
  on('#draftagreement', async () => { const v = Object.fromEntries(new FormData(m.querySelector('form'))); const draft = await api('/api/agreements/draft', 'POST', v); m.querySelector('[name=terms]').value = draft.text; toast(draft.notice, !draft.ai); }, m);
  on('#signcustomer', () => {
    const s = document.createElement('div'); s.className = 'back'; s.innerHTML = `<div class="box" role="dialog" aria-modal="true" aria-label="Customer signature"><div class="row between"><h2>Customer signature</h2><button type="button" id="closesignature">Close</button></div><p class="muted small">Ask the customer to sign in the box using a finger or mouse.</p><canvas id="signaturepad" width="700" height="300" style="width:100%;height:180px;background:#fff;border:1px solid #999;border-radius:8px;touch-action:none"></canvas><div class="row"><button type="button" id="clearsignature">Clear</button><button type="button" class="primary" id="usesignature">Use signature</button></div></div>`; $('#modal').appendChild(s);
    const c = s.querySelector('#signaturepad'), x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.strokeStyle = '#111'; x.lineWidth = 5; x.lineCap = 'round'; let down = false, marks = 0;
    const point = e => { const r = c.getBoundingClientRect(), p = e.touches ? e.touches[0] : e; return [(p.clientX - r.left) * c.width / r.width, (p.clientY - r.top) * c.height / r.height]; };
    c.onpointerdown = e => { down = true; c.setPointerCapture(e.pointerId); const p = point(e); x.beginPath(); x.moveTo(...p); marks++; };
    c.onpointermove = e => { if (!down) return; x.lineTo(...point(e)); x.stroke(); marks++; }; c.onpointerup = () => down = false;
    on('#closesignature', () => s.remove(), s); on('#clearsignature', () => { x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); marks = 0; }, s);
    on('#usesignature', () => { if (marks < 4) throw new Error('Please sign in the box first'); signatureData = c.toDataURL('image/jpeg', .85); s.remove(); m.querySelector('#signaturestate').textContent = 'Customer signature captured. You can now save the agreement.'; }, s);
  }, m);
  onSubmit(m.querySelector('form'), async v => { if (!signatureData) throw new Error('Capture the customer signature before saving'); const a = await api('/api/agreements', 'POST', { ...v, signatureData }); closeModal(); await go('agreements'); await openAgreementDocument(a, signatureData); });
}
async function viewCustomers() {
  const customers = await api('/api/customers');
  const card = c => `<div class="card"><div class="row between"><div><b>${esc(c.name)}</b><div class="small muted">${esc(c.phone || c.email || 'No contact saved')}</div></div><div class="right"><b>${money(c.totalSpent)}</b><span class="small muted">${c.salesCount} purchase${c.salesCount === 1 ? '' : 's'}</span></div></div>${c.notes ? `<p class="small muted">${esc(c.notes)}</p>` : ''}<div class="row"><button data-edit-customer="${c.id}">Edit</button>${boss() ? `<button class="danger" data-delete-customer="${c.id}">Delete customer</button>` : ''}</div></div>`;
  $('main').innerHTML = `<div class="row between"><div><h1>Customers</h1><p class="muted">Customer contact details and real purchase totals from completed sales.</p></div><button class="primary" id="newcustomer">Add customer</button></div><div style="margin-top:1rem">${customers.map(card).join('') || '<div class="card"><p class="muted">No customers yet. A customer is also saved when their name is added to a sale.</p></div>'}</div>`;
  on('#newcustomer', () => customerForm());
  on('[data-edit-customer]', el => customerForm(customers.find(c => c.id === el.dataset.editCustomer)));
  on('[data-delete-customer]', el => {
    const customer = customers.find(c => c.id === el.dataset.deleteCustomer);
    if (confirm(`Delete customer ${customer.name}? Their previous sales stay in the records.`)) run(async () => { await api(`/api/customers/${customer.id}`, 'DELETE', {}); await go('customers'); toast('Customer archived'); });
  });
}
function customerForm(customer) {
  const m = modal(customer ? 'Edit customer' : 'Add customer', `<form>${field('Customer name', 'name', 'required', customer?.name)}<div class="two">${field('Phone', 'phone', '', customer?.phone)}${field('Email', 'email', 'type="email"', customer?.email)}</div>${field('Address', 'address', '', customer?.address)}${photoField('Customer picture')}<label>Notes <span class="muted">(optional)</span><textarea name="notes" maxlength="400" rows="3">${esc(customer?.notes || '')}</textarea></label><button class="primary" type="submit">Save customer</button></form>`);
  const photo = bindPhoto(m); if (customer?.photoData) { const preview = m.querySelector('[data-preview]'); preview.src = customer.photoData; preview.hidden = false; }
  onSubmit(m.querySelector('form'), async values => { await photo.busy; await api(customer ? `/api/customers/${customer.id}` : '/api/customers', customer ? 'PUT' : 'POST', { ...values, photoData: photo.data }); closeModal(); await go('customers'); toast('Customer saved'); });
}
async function inventoryHistory(product) {
  const items = await api(`/api/inventory?productId=${encodeURIComponent(product.id)}`);
  const rows = items.map(m => `<tr><td>${esc(Docs.when(me.shop, m.at))}</td><td>${esc(m.reason)}</td><td class="num ${m.change < 0 ? 'low' : ''}">${m.change > 0 ? '+' : ''}${m.change}</td><td class="num">${m.after}</td><td>${esc(m.by)}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No tracked movement yet. New sales and stock adjustments will appear here.</td></tr>';
  const canAdjust = boss() || me.shop.managerCanAdd;
  const m = modal(`Stock history: ${product.name}`, `<p class="muted">Current stock: ${product.stock === null ? 'Not tracked' : product.stock}</p>${canAdjust && product.stock !== null ? `<form class="stock-adjust"><div class="two">${field('Adjustment (+ add / - remove)', 'change', 'type="number" step="1" required')}${field('Reason', 'reason', 'required maxlength="120"')}</div><button class="primary" type="submit">Save stock adjustment</button></form>` : ''}<div class="scroll"><table><tr><th>When</th><th>Reason</th><th class="num">Change</th><th class="num">After</th><th>By</th></tr>${rows}</table></div>`);
  const form = m.querySelector('form'); if (form) onSubmit(form, async values => { await api(`/api/products/${product.id}/adjust-stock`, 'POST', values); closeModal(); await go('products'); toast('Stock adjusted and recorded'); });
}

/* ---------- boss: records ---------- */
function askPassword(then, intro = 'Enter your boss password to open the records.') {
  if (!navigator.onLine && offlineUnlocked) return then();
  const m = modal('Records are locked', `<p>${esc(intro)}</p><form>${field('Password', 'password', 'type="password" required autocomplete="current-password"')}<button type="submit" class="primary">Open records</button></form>`);
  onSubmit(m.querySelector('form'), async v => { await api('/api/unlock', 'POST', v); closeModal(); await then(); });
}
async function checkDayEnd() {
  if (!me || !boss() || modalOpen()) return;
  const days = me.pendingDays, key = days.join();
  if (!days.length || key === snoozed) return;
  snoozed = key; // Ask once. The banner in Records keeps it available.
  const label = days.length === 1 ? days[0] : `${days.length} days (${days[0]} to ${days[days.length - 1]})`;
  if (window.Notification?.permission === 'granted') { try { new Notification('MAT Records: closing report ready', { body: label }); } catch {} }
  askPassword(async () => { recRange = { from: days[0], to: days[days.length - 1], review: days }; await go('records'); }, `The shop has closed. Your report for ${label} is ready. Enter your password to see it.`);
}
function creditAlarm() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext; if (!Ctx) return;
    const audio = new Ctx(), osc = audio.createOscillator(), gain = audio.createGain();
    osc.frequency.value = 880; gain.gain.setValueAtTime(.08, audio.currentTime); gain.gain.exponentialRampToValueAtTime(.001, audio.currentTime + .65);
    osc.connect(gain).connect(audio.destination); osc.start(); osc.stop(audio.currentTime + .65);
  } catch {}
}
function stopCreditAlarm() {
  if (creditAlarmTimer) clearInterval(creditAlarmTimer); creditAlarmTimer = null;
  try { speechSynthesis.cancel(); } catch {}
  document.querySelector('#credit-alarm')?.remove();
}
function speakCreditAlert(items) {
  if (!('speechSynthesis' in window)) return;
  const summary = items.slice(0, 3).map(x => `${x.customer} has not paid ${Docs.fmt(me.shop, x.amount)} for ${x.item}.`).join(' ');
  try { speechSynthesis.cancel(); const message = new SpeechSynthesisUtterance(`Attention. Overdue credit payment. ${summary}`); message.rate = .9; message.pitch = 1; speechSynthesis.speak(message); } catch {}
}
function showCreditAlarm(items) {
  if (document.querySelector('#credit-alarm')) return;
  const details = items.map(x => `<article class="credit-alarm-item"><b>${esc(x.customer)}</b><span>${esc(x.item)}</span><strong>${money(x.amount)}</strong><small>Due ${esc(x.due)} · ${x.kind === 'agreement' ? 'credit agreement' : 'credit record'}</small></article>`).join('');
  const alarm = document.createElement('section'); alarm.id = 'credit-alarm'; alarm.setAttribute('role', 'alertdialog'); alarm.setAttribute('aria-modal', 'true');
  alarm.innerHTML = `<div class="credit-alarm-panel"><p class="eyebrow">Payment overdue</p><h1>Credit payment alarm</h1><p class="credit-alarm-lead">Action is needed for the following customer credit payment${items.length === 1 ? '' : 's'}.</p><div class="credit-alarm-list">${details}</div><div class="credit-alarm-actions"><button class="primary" id="creditalarmgo">Open Credit page</button><button id="creditalarmsnooze">Silence for this reminder period</button></div><p class="small">The alarm repeats while this screen is open. Mark paid records only after payment has been confirmed.</p></div>`;
  document.body.appendChild(alarm); creditAlarm(); creditAlarmTimer = setInterval(creditAlarm, 2200); speakCreditAlert(items);
  alarm.querySelector('#creditalarmgo').onclick = async () => { stopCreditAlarm(); await go('credit'); };
  alarm.querySelector('#creditalarmsnooze').onclick = () => { stopCreditAlarm(); lastCreditAlert = Date.now(); };
}
async function checkCreditAlerts() {
  if (!me || modalOpen() || document.hidden || !navigator.onLine) return;
  try {
    const alerts = await api('/api/credit-alerts');
    if (!alerts.overdue.length || Date.now() - lastCreditAlert < alerts.intervalMinutes * 60e3) return;
    lastCreditAlert = Date.now();
    const names = alerts.overdue.slice(0, 3).map(x => x.customer).join(', ');
    const label = `${alerts.overdue.length} credit payment${alerts.overdue.length === 1 ? '' : 's'} due: ${names}`;
    toast(label, true); showCreditAlarm(alerts.overdue);
    if (window.Notification?.permission === 'granted') { try { new Notification('MAT Records: credit payment due', { body: label }); } catch {} }
  } catch {}
}
setInterval(async () => {
  if (!me || modalOpen() || document.hidden) return;
  try { me = await api('/api/me'); await checkDayEnd(); await checkCreditAlerts(); await checkMailbox(); await checkStoreHealth(); await refreshActiveView(); } catch {}
}, 15000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && me && !modalOpen()) run(async () => { me = await api('/api/me'); await checkDayEnd(); await checkCreditAlerts(); await checkMailbox(); await checkStoreHealth(); await refreshActiveView(); });
});
window.addEventListener('online', () => run(async () => { connectionStatus(); await syncOfflineChanges(); await prepareOfflineData(); await refreshActiveView(); toast('Back online. Records are synchronizing automatically.'); }));

async function viewRecords() {
  me = await api('/api/me');
  recRange = recRange || { from: me.today, to: me.today };
  let r;
  try { r = await api(`/api/records?from=${recRange.from}&to=${recRange.to}`); }
  catch (e) {
    if (e.code !== 'locked') throw e;
    $('main').innerHTML = '<div class="center"><h1>🔒 Boss records</h1><p class="muted">Protected by your password.</p><p style="margin-top:1rem"><button class="primary" id="unlock">Unlock</button></p></div>';
    on('#unlock', () => askPassword(() => go('records'))); return askPassword(() => go('records'));
  }
  const table = (title, list, unit) => `<div class="card"><h2>${title}</h2><div class="scroll"><table><tr><th>Name</th><th class="num">${unit}</th><th class="num">Money</th></tr>${list.map(x => `<tr><td>${esc(x.name)}</td><td class="num">${x.count}</td><td class="num">${money(x.total)}</td></tr>`).join('') || '<tr><td colspan="3" class="muted">No sales</td></tr>'}</table></div></div>`;
  const due = (recRange.review || []).filter(d => me.pendingDays.includes(d));
  $('main').innerHTML = `<div class="row between"><h1>Records</h1><button id="lock">Lock now</button></div>
    ${due.length ? `<div class="card"><b>Closing report: ${esc(due.join(', '))}</b><p><button class="primary" id="reviewed">I have reviewed it</button></p></div>`
      : me.pendingDays.length ? `<div class="card"><b>${me.pendingDays.length} closing report(s) waiting</b><p><button class="primary" id="showdue">Show them</button></p></div>` : ''}
    <form class="card"><div class="two">${field('From', 'from', 'type="date" required', recRange.from)}${field('To', 'to', 'type="date" required', recRange.to)}</div><div class="row"><button type="submit" class="primary">Show</button><button type="button" id="today">Today</button></div></form>
    <div class="stats">${[['Money from sales', money(r.total)], ['Sales', r.saleCount], ['Items sold', r.itemCount], ['Discounts', money(r.discounts)], ['Tax', money(r.tax)], ['Voided', r.voided], ['Price checks', r.checks]].map(([a, b]) => `<div class="stat"><span class="small muted">${a}</span><b>${b}</b></div>`).join('')}</div>
    <div class="row" style="margin-bottom:1rem"><button id="repdoc">Print / save report</button><button id="csv">Spreadsheet (CSV)</button><button id="backup">Download backup</button><button id="restore">Restore backup</button></div>
    ${table('By staff', r.byStaff, 'Sales')}${table('Products sold', r.byProduct, 'Quantity')}${table('By payment type', r.byPayment, 'Sales')}
    <div class="card"><h2>Every entry</h2><div class="scroll"><table><tr><th>No. / time</th><th>Who</th><th>Items</th><th class="num">Total</th><th></th></tr>${r.txns.map(t => `<tr>
      <td><b>${esc(t.no)}</b><br><span class="small muted">${esc(Docs.when(me.shop, t.at))}</span><br><span class="badge">${esc(t.status)}</span></td><td>${esc(t.by)}<br><span class="small muted">${esc(t.role)}</span></td>
      <td>${t.items.map(i => `${i.qty} × ${esc(i.name)}`).join('<br>')}${t.photo ? `<br><button class="link" data-pic="${esc(t.photo)}">View photo</button>` : ''}${t.voidReason ? `<br><span class="low small">${esc(t.voidReason)}</span>` : ''}</td>
      <td class="num">${money(t.total)}</td><td><button data-doc="${t.id}">Open</button>${t.type === 'sale' && t.status === 'completed' ? ` <button class="danger" data-void="${t.id}">Void</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="muted">No entries for these dates</td></tr>'}</table></div></div>
    <div class="card"><h2>Changes and account activity</h2>${r.activity.map(a => `<div class="line"><div class="grow">${esc(a.action)}<div class="small muted">${esc(a.by)} (${esc(a.role)}) · ${esc(Docs.when(me.shop, a.at))}</div></div></div>`).join('') || '<p class="muted">Nothing changed in these dates.</p>'}</div>`;
  onSubmit($('main form'), async v => { recRange = v; await go('records'); });
  on('#today', async () => { recRange = null; await go('records'); });
  on('#lock', async () => { await api('/api/lock', 'POST', {}); await go('sell'); });
  on('#showdue', async () => { const d = me.pendingDays; recRange = { from: d[0], to: d[d.length - 1], review: d }; await go('records'); });
  // The password may have timed out, so ask again when needed.
  const guarded = fn => async el => { try { await fn(el); } catch (e) { if (e.code !== 'locked') throw e; askPassword(() => go('records')); } };
  on('#reviewed', guarded(async () => { await api('/api/records/reviewed', 'POST', { days: due }); delete recRange.review; await go('records'); toast('Marked as reviewed'); }));
  on('#repdoc', () => docModal('Sales report', Docs.report(me.shop, r), `report_${r.from}_${r.to}`));
  on('#csv', () => {
    // A leading quote stops spreadsheet programs from running typed text as a formula.
    const cell = v => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
    const rows = [['Number', 'Type', 'Status', 'Business day', 'Time', 'Staff', 'Customer', 'Payment', 'Items', 'Discount', 'Tax', 'Total'],
      ...r.txns.map(t => [t.no, t.type, t.status, t.day, Docs.when(me.shop, t.at), t.by, t.customer, t.payment, t.items.map(i => `${i.qty} x ${i.name} @ ${(i.price / 100).toFixed(2)}`).join('; '), (t.discount / 100).toFixed(2), (t.tax / 100).toFixed(2), (t.total / 100).toFixed(2)])];
    Docs.download(new Blob(['﻿' + rows.map(x => x.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }), `records_${r.from}_${r.to}.csv`);
  });
  on('#backup', guarded(async () => Docs.download(new Blob([JSON.stringify(await api('/api/backup'), null, 2)], { type: 'application/json' }), `mat-backup_${me.today}.json`)));
  on('#restore', guarded(() => {
    const m = modal('Restore a MAT Records backup', `<p class="low">This replaces this shop's products, transactions, customers, agreements, credits, expenses, messages, and operations records with the selected backup. This cannot be undone.</p><form><label>Backup file<input type="file" name="backup" accept="application/json,.json" required></label>${field(`Type the shop registration code (${esc(me.shop.code)}) to confirm`, 'confirm', 'required autocapitalize="characters"')}<button class="danger" type="submit">Restore backup now</button></form>`);
    onSubmit(m.querySelector('form'), async v => {
      const file = m.querySelector('[name="backup"]').files[0];
      if (!file) throw new Error('Choose a backup file');
      let backup;
      try { backup = JSON.parse(await file.text()); } catch { throw new Error('That file is not valid JSON'); }
      await api('/api/backup/restore', 'POST', { backup, confirm: v.confirm.trim().toUpperCase() });
      closeModal(); await go('records'); toast('Backup restored. Review the restored records carefully.');
    });
  }));
  on('[data-doc]', el => showDocument(r.txns.find(t => t.id === el.dataset.doc)));
  on('[data-pic]', el => modal('Photo of sale', `<img class="docimg" src="/photos/${esc(el.dataset.pic)}" alt="Photo of the goods">`));
  on('[data-void]', el => {
    const m = modal('Void this sale', `<p class="muted">It stays in the records, marked as voided, and stock is returned.</p><form>${field('Reason', 'reason', 'required')}<button type="submit" class="primary">Void sale</button></form>`);
    onSubmit(m.querySelector('form'), async v => {
      try { await api(`/api/records/${el.dataset.void}/void`, 'POST', v); closeModal(); await go('records'); }
      catch (e) { if (e.code !== 'locked') throw e; askPassword(() => go('records')); }
    });
  });
}
// Clear the records from the screen once the unlock time has run out.
setInterval(async () => {
  if (!me || tab !== 'records' || !$('#lock')) return;
  try { const now = await api('/api/me'); if (!now.unlocked) { closeModal(); await go('records'); } } catch {}
}, 30000);

/* ---------- boss: staff and settings ---------- */
async function viewStaff() {
  const staff = await api('/api/staff');
  $('main').innerHTML = `<div class="card"><h2>Shop registration code</h2><p class="code">${esc(me.shop.code)}</p><p class="muted small">Staff sign in with this code, their username and password.</p>
      <div style="max-width:170px;background:#fff;border-radius:8px">${Docs.qrSvg(location.origin + '/')}</div><p class="small muted">Staff can scan this to open the app at ${esc(location.origin)}</p></div>
    <div class="row between"><h1>Staff</h1><button class="primary" id="news">Sign up staff</button></div><div style="margin-top:1rem">${staff.map(u => `<div class="card"><div class="row between"><div><b>${esc(u.name)}</b> <span class="badge">${u.role}</span><div class="small muted">Username: ${esc(u.username)}${u.active ? '' : ' · turned off'}</div></div>
    <div class="row"><button data-card="${u.id}">Print / download card</button><button data-reset="${u.id}">Reset sign-in</button><button class="${u.active ? 'danger' : ''}" data-toggle="${u.id}">${u.active ? 'Turn off' : 'Turn on'}</button><button class="danger" data-delete-staff="${u.id}">Delete staff</button></div></div></div>`).join('') || '<p class="muted">No staff yet.</p>'}</div>`;
  on('[data-card]', el => {
    const u = staff.find(x => x.id === el.dataset.card);
    showStaffAccessCard(u, '', false);
    toast('This card has no password. Reset sign-in to issue a new password card.');
  });
  on('#news', () => {
    const m = modal('Sign up staff', `<form><label>Role<select name="role"><option value="worker">Worker</option><option value="manager">Manager</option></select></label>
      ${field('Full name', 'name', 'required')}${field('Username', 'username', 'required autocapitalize="none" autocomplete="off"')}${field('Password', 'password', passAttrs + ' required')}
      <div id="pinbox" hidden>${field('Manager\'s 6-digit recovery PIN', 'pin', pinAttrs)}</div><button type="submit" class="primary">Create account</button></form>`);
    const role = m.querySelector('[name=role]'); role.onchange = () => m.querySelector('#pinbox').hidden = role.value !== 'manager';
    onSubmit(m.querySelector('form'), async v => {
      const staffAccount = await api('/api/staff', 'POST', v);
      closeModal(); await go('staff');
      showStaffAccessCard(staffAccount, v.password, false);
      toast('Account created. Print or save the access card now.');
    });
  });
  on('[data-reset]', el => {
    const u = staff.find(x => x.id === el.dataset.reset);
    const m = modal(`Reset sign-in: ${u.name}`, `<form>${field('New password <span class="muted">(empty = keep)</span>', 'password', passAttrs)}${u.role === 'manager' ? field('New recovery PIN <span class="muted">(empty = keep)</span>', 'pin', pinAttrs) : ''}<button type="submit" class="primary">Save</button></form>`);
    onSubmit(m.querySelector('form'), async v => {
      if (!v.password && !v.pin) throw new Error('Enter something to change');
      const updated = await api(`/api/staff/${u.id}`, 'PUT', v);
      closeModal(); await go('staff');
      if (v.password) {
        showStaffAccessCard(updated, v.password, true);
        toast('Password reset. Print or save the new access card now.');
      } else toast('Saved. That person must sign in again.');
    });
  });
  on('[data-toggle]', async el => { const u = staff.find(x => x.id === el.dataset.toggle); await api(`/api/staff/${u.id}`, 'PUT', { active: !u.active }); await go('staff'); });
  on('[data-delete-staff]', el => {
    const u = staff.find(x => x.id === el.dataset.deleteStaff);
    if (!confirm(`Delete ${u.name}'s staff account? They will be signed out immediately and will no longer be able to sign in. Previous receipts and audit records will remain.`)) return;
    run(async () => { await api(`/api/staff/${u.id}`, 'DELETE', {}); await go('staff'); toast(`${u.name}'s staff account was deleted`); });
  });
}
async function viewSettings() {
  const s = me.shop;
  const check = (name, label) => `<label><input type="checkbox" name="${name}" ${s[name] ? 'checked' : ''}>${label}</label>`;
  $('main').innerHTML = `<h1>Shop settings</h1><form class="card" style="margin-top:1rem"><div class="two">${field('Business name', 'name', 'required', s.name)}${field('Phone', 'phone', '', s.phone)}</div>${field('Address', 'address', '', s.address)}
    <div class="two">${field('Closing time', 'closingTime', 'type="time" required', s.closingTime)}${field('Time zone', 'timezone', 'required', s.timezone)}${field('Currency', 'currency', 'required maxlength="6"', s.currency)}${field('Tax %', 'taxRate', 'type="number" min="0" max="100" step="0.01"', s.taxRate)}${field('Credit reminder interval (minutes)', 'creditReminderMinutes', 'type="number" min="1" max="1440" step="1" required', s.creditReminderMinutes || 120)}</div>
    ${field('Message at the bottom of receipts', 'footer', '', s.footer)}<h3 style="margin:.5rem 0">What managers may do</h3>
    ${check('managerCanAdd', 'Add new products and set their first price')}${check('managerCanPrice', 'Change prices of existing products')}${check('managerCanDiscount', 'Give discounts')}
    <button type="submit" class="primary">Save settings</button></form>
    <div class="card"><h2>Store access</h2><p class="muted small">${s.locked ? 'The store is locked. Managers and workers can sign in but cannot make any changes.' : 'The store is open for managers and workers.'}</p><p><button class="${s.locked ? 'primary' : 'danger'}" id="storelock">${s.locked ? 'Open store for staff' : 'Lock store for staff'}</button></p></div>
    <div class="card"><h2>Closing alert</h2><p class="muted small">The report pops up while the app is open, or the next time you open it. You can also allow a notification for when the app is open in the background.</p><p><button id="notify">Allow notifications</button></p></div>`;
  onSubmit($('main form'), async v => {
    await api('/api/settings', 'PUT', { ...v, managerCanAdd: !!v.managerCanAdd, managerCanPrice: !!v.managerCanPrice, managerCanDiscount: !!v.managerCanDiscount });
    me = await api('/api/me'); shell(); await go('settings'); toast('Settings saved');
  });
  on('#storelock', async () => {
    const locked = !s.locked;
    if (!confirm(locked ? 'Lock the store for all managers and workers? They will stay signed in but cannot take actions.' : 'Open the store for managers and workers?')) return;
    await api('/api/store-lock', 'POST', { locked }); me = await api('/api/me'); shell(); await go('settings'); toast(locked ? 'Store locked for staff' : 'Store opened for staff');
  });
  on('#notify', async () => { if (!window.Notification) throw new Error('This device does not support notifications here'); toast(await Notification.requestPermission() === 'granted' ? 'Notifications allowed' : 'Notifications not allowed'); });
}
function viewAccount() {
  $('main').innerHTML = `<h1>My account</h1><form class="card" style="margin-top:1rem">${field('Current password', 'current', 'type="password" required autocomplete="current-password"')}
    ${field('New password <span class="muted">(empty = keep)</span>', 'password', passAttrs)}${lead() ? field('New 6-digit recovery PIN <span class="muted">(empty = keep)</span>', 'pin', pinAttrs) : ''}
    <button type="submit" class="primary">Save changes</button></form>${installButton()}`;
  onSubmit($('main form'), async (v, form) => { await api('/api/account', 'POST', v); form.reset(); toast('Saved'); });
  bindInstall();
}

/* ---------- install as an app ---------- */
const standalone = () => matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches || window.navigator.standalone === true;
const installButton = () => standalone() ? '<p class="center small muted">MAT Records is running as an installed app.</p>' : '<p class="center"><button data-install>⬇ Install MAT Records app</button></p>';
function bindInstall() {
  on('[data-install]', async () => {
    if (installEvent) { installEvent.prompt(); await installEvent.userChoice; installEvent = null; return; }
    modal('Install MAT Records', `<p><b>Android:</b> choose <b>Install app</b> in Chrome's ⋮ menu. Do not choose “Add to Home screen” when “Install app” is available; that can create a normal browser shortcut with Chrome branding.</p><p><b>iPhone / iPad:</b> tap Share, then “Add to Home Screen”.</p><p><b>Computer:</b> click the install icon in the address bar.</p><p class="muted small">After installation, close the browser tab and open MAT Records from the phone's app drawer/home screen. The first sign-in and initial Sync must be online; then workers can record permitted work offline and synchronize later.</p>`);
  });
}
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; });
addEventListener('appinstalled', () => { installEvent = null; toast('MAT Records installed. Open it from your app drawer.'); });
addEventListener('online', async () => { connectionStatus(); await syncOfflineChanges(); toast('You are back online.'); });
addEventListener('offline', connectionStatus);
connectionStatus();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {});
boot();
