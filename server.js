// MAT Records server. No npm packages needed: just Node.js 18 or newer.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Dependency-free local environment loader. Hosting providers supply these
// values directly, so this never overwrites an existing environment variable.
const envFile = path.join(__dirname, '.env');
if (fs.existsSync(envFile)) fs.readFileSync(envFile, 'utf8').split(/\r?\n/).forEach(line => {
  const m = /^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
});

const PORT = process.env.PORT || 3000;
const SERVERLESS = Boolean(process.env.VERCEL || process.env.VERCEL_REGION || process.env.AWS_LAMBDA_FUNCTION_NAME);
// Vercel functions cannot write beside deployed source files. This temporary
// path makes the web app load there, but production records still require
// DATA_DIR on a persistent disk or a managed database.
// A Vercel function has no persistent project disk. Ignore a copied local
// DATA_DIR such as ./data there; only /tmp is writable and it is temporary.
const localDataDir = process.env.DATA_DIR;
const DATA = SERVERLESS
  ? (localDataDir && path.resolve(localDataDir).startsWith(path.resolve('/tmp') + path.sep) ? localDataDir : path.join('/tmp', 'mat-records-data'))
  : (localDataDir || path.join(__dirname, 'data'));
const PUB = path.join(__dirname, 'public');
const DB_FILE = path.join(DATA, 'db.json');
const PHOTOS = path.join(DATA, 'photos');
fs.mkdirSync(PHOTOS, { recursive: true });
fs.mkdirSync(path.join(DATA, 'backups'), { recursive: true });

/* ---------- storage ---------- */
const emptyDb = () => ({ shops: [], users: [], sessions: {}, products: [], txns: [], log: [], customers: [], inventory: [], agreements: [], credits: [], expenses: [], suppliers: [], cashCounts: [], attendance: [], losses: [], notices: [], messages: [], purchaseOrders: [], returns: [], deliveries: [], approvals: [], backups: [] });
// Vercel environment variables are strings.  Accept either the three
// individual service-account fields, or one complete service-account JSON
// value. The latter is easier to paste safely in the Vercel dashboard and
// prevents a multi-line private key from being cut off.
function serviceAccountFromEnvironment() {
  const raw = (process.env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return {};
  try {
    const decoded = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8');
    const account = JSON.parse(decoded);
    return { projectId: account.project_id, email: account.client_email, privateKey: account.private_key };
  } catch {
    return { invalid: true };
  }
}
function privateKey(value) {
  let key = String(value || '').trim().replace(/^['"]|['"]$/g, '').replace(/\\n/g, '\n');
  if (!key && process.env.FIREBASE_PRIVATE_KEY_BASE64) {
    try { key = Buffer.from(process.env.FIREBASE_PRIVATE_KEY_BASE64, 'base64').toString('utf8'); } catch {}
  }
  return key.includes('BEGIN PRIVATE KEY') ? key : '';
}
const serviceAccount = serviceAccountFromEnvironment();
const firebaseProject = serviceAccount.projectId || process.env.FIREBASE_PROJECT_ID;
const firebaseEmail = serviceAccount.email || process.env.FIREBASE_CLIENT_EMAIL;
const firebaseKey = privateKey(serviceAccount.privateKey || process.env.FIREBASE_PRIVATE_KEY);
const firestoreEnabled = Boolean(firebaseProject && firebaseEmail && firebaseKey);
const missingFirebaseVariables = [
  !firebaseProject && 'FIREBASE_PROJECT_ID',
  !firebaseEmail && 'FIREBASE_CLIENT_EMAIL',
  !firebaseKey && 'FIREBASE_PRIVATE_KEY',
  serviceAccount.invalid && 'valid FIREBASE_SERVICE_ACCOUNT_JSON'
].filter(Boolean);
const firestoreDocument = firestoreEnabled ? `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(firebaseProject)}/databases/(default)/documents/mat_records/state` : '';
let firebaseToken = { value: '', expires: 0 };
let db = emptyDb();
// A damaged data file must stop the server, never be silently replaced.
if (!firestoreEnabled && fs.existsSync(DB_FILE)) db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
// Forward-compatible migration for stores created before inventory and customer
// records were introduced. Existing records are preserved exactly as they are.
function normalizeDb() {
  for (const key of ['shops', 'users', 'products', 'txns', 'log', 'customers', 'inventory', 'agreements', 'credits', 'expenses', 'suppliers', 'cashCounts', 'attendance', 'losses', 'notices', 'messages', 'purchaseOrders', 'returns', 'deliveries', 'approvals', 'backups']) {
    if (!Array.isArray(db[key])) db[key] = [];
  }
  if (!db.sessions || typeof db.sessions !== 'object' || Array.isArray(db.sessions)) db.sessions = {};
}
normalizeDb();

const b64url = value => Buffer.from(value).toString('base64url');
async function firestoreAccessToken() {
  if (firebaseToken.value && firebaseToken.expires > Date.now() + 60e3) return firebaseToken.value;
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({ iss: firebaseEmail, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 }));
  const signer = crypto.createSign('RSA-SHA256'); signer.update(`${header}.${claim}`); signer.end();
  const assertion = `${header}.${claim}.${signer.sign(firebaseKey).toString('base64url')}`;
  const response = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) throw new Error('Firebase authentication failed');
  firebaseToken = { value: body.access_token, expires: Date.now() + Number(body.expires_in || 3600) * 1000 };
  return firebaseToken.value;
}
async function firestoreLoad() {
  const token = await firestoreAccessToken();
  const response = await fetch(firestoreDocument, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status === 404) return;
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.fields?.state?.stringValue) throw new Error('Firebase database could not be read');
  db = JSON.parse(body.fields.state.stringValue); normalizeDb();
}
async function firestoreSave() {
  const token = await firestoreAccessToken();
  const response = await fetch(firestoreDocument, { method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { state: { stringValue: JSON.stringify(db) } } }) });
  if (!response.ok) throw new Error('Firebase database could not be saved');
}
const storageReady = firestoreEnabled ? firestoreLoad() : Promise.resolve();

async function save() {
  if (firestoreEnabled) return firestoreSave();
  // Serverless platforms only allow writes under /tmp. A direct write avoids
  // deployment-filesystem rename errors; this data remains temporary and is
  // not a substitute for a managed database.
  if (SERVERLESS) {
    fs.writeFileSync(DB_FILE, JSON.stringify(db), { mode: 0o600 });
    return;
  }
  const day = new Date().toISOString().slice(0, 10);
  const backup = path.join(DATA, 'backups', `db-${day}.json`);
  if (fs.existsSync(DB_FILE) && !fs.existsSync(backup)) fs.copyFileSync(DB_FILE, backup);
  fs.writeFileSync(DB_FILE + '.tmp', JSON.stringify(db), { mode: 0o600 });
  fs.renameSync(DB_FILE + '.tmp', DB_FILE);
}

/* ---------- helpers ---------- */
class Fail extends Error { constructor(msg, status = 400, code) { super(msg); this.status = status; this.code = code; } }
const need = (cond, msg, status, code) => { if (!cond) throw new Fail(msg, status, code); };
const id = () => crypto.randomBytes(9).toString('hex');
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const text = (v, max = 100) => String(v ?? '').trim().slice(0, max);
function randomCode(len) {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: len }, () => abc[crypto.randomInt(abc.length)]).join('');
}
function hash(secret) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(String(secret), salt, 32).toString('hex');
}
function verify(secret, stored) {
  if (!stored) return false;
  const [salt, key] = stored.split(':');
  return crypto.timingSafeEqual(Buffer.from(key, 'hex'), crypto.scryptSync(String(secret), salt, 32));
}
const checkPassword = p => { need(typeof p === 'string' && p.length >= 8 && p.length <= 200, 'Password must be at least 8 characters'); return p; };
const checkPin = p => {
  need(/^\d{6}$/.test(p || ''), 'Recovery PIN must be exactly 6 digits');
  need(!/^(\d)\1{5}$/.test(p) && p !== '123456' && p !== '654321', 'That PIN is too easy to guess');
  return p;
};
// Money is kept as whole cents so totals never drift.
function money(v, label = 'Amount') {
  const n = Number(v);
  need(v !== '' && v !== null && Number.isFinite(n) && n >= 0 && n <= 1e12, `${label} is not a valid amount`);
  return Math.round(n * 100);
}
// Agreement drafts are printed directly onto a signed business document.
// Keep them clean plain text even when an AI provider replies in Markdown.
function professionalAgreement(value) {
  return text(value, 6000)
    .replace(/\r/g, '')
    .replace(/\*+/g, '')
    .replace(/^\s*(?:[-•]+)\s*/gm, '')
    .replace(/^\s*#{1,6}\s*/gm, '')
    .replace(/^\s*CREDIT SALE AGREEMENT\s*\n+/i, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
async function creditDraft(ctx, b) {
  const customer = text(b.customer, 80), item = text(b.item, 120), due = text(b.due, 30), notes = text(b.notes, 800);
  const amount = money(b.amount, 'Credit amount');
  need(customer && item && due, 'Customer, item, and payment due date are required');
  const facts = `Business: ${ctx.shop.name}\nCustomer: ${customer}\nItem or service: ${item}\nCredit amount: ${ctx.shop.currency} ${(amount / 100).toFixed(2)}\nPayment due: ${due}\nExtra agreed details: ${notes || 'None'}`;
  const fallback = `1. CREDIT SALE\nThe Business agrees to provide the item or service described in the agreed sale details to the Customer on credit. The Customer confirms receipt of that item or service.\n\n2. AMOUNT AND PAYMENT DATE\nThe Customer agrees to pay the full credit amount stated in the agreed sale details on or before the payment due date.\n\n3. ADDITIONAL AGREED TERMS\n${notes || 'No additional written terms have been provided.'}\n\n4. CHANGES TO THIS AGREEMENT\nAny change to this Agreement must be written down and accepted by both Parties before it takes effect.\n\n5. COPIES AND REVIEW\nThe Customer and the Business should each keep a copy of this signed Agreement. The Business has reviewed this document before presenting it for signature.\n\n6. IMPORTANT NOTICE\nThis is a general business template and must be reviewed for local legal and consumer-protection requirements before signing.`;
  if (!process.env.NVIDIA_API_KEY) return { text: fallback, ai: false, notice: 'AI is not configured. A safe review-required template was created.' };
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', { method: 'POST', signal: controller.signal, headers: { Authorization: `Bearer ${process.env.NVIDIA_API_KEY}`, Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ model: process.env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-bolt-e4b', temperature: 0.15, max_tokens: 1000, messages: [{ role: 'system', content: 'You draft formal credit-sale clauses for an agreement that already contains the title, parties, recitals, sale details, signatures, and business watermark. Return clauses only. Use this exact numbered structure: 1. CREDIT SALE; 2. AMOUNT AND PAYMENT DATE; 3. ADDITIONAL AGREED TERMS; 4. CHANGES TO THIS AGREEMENT; 5. COPIES AND REVIEW; 6. IMPORTANT NOTICE. Place a clear professional paragraph below every heading. Use only the supplied facts. Do not invent laws, fees, penalties, witnesses, addresses, governing law, or legal rights. Do not claim to be a lawyer and do not give jurisdiction-specific legal advice. Never use Markdown, asterisks, hash marks, bullet symbols, or conversational AI wording. The document must be suitable for professional printing and signing.' }, { role: 'user', content: facts }] }) });
    const json = await response.json().catch(() => ({}));
    const drafted = professionalAgreement(json?.choices?.[0]?.message?.content);
    if (!response.ok || !drafted) throw new Error('AI provider unavailable');
    return { text: drafted, ai: true, notice: 'Professional AI draft created. Review every term before signing.' };
  } catch { return { text: fallback, ai: false, notice: 'NVIDIA AI was unavailable. A safe review-required template was created.' }; }
  finally { clearTimeout(timer); }
}
function aiMessageCommand(ctx, question) {
  const match = /^(?:please\s+)?(?:send|tell)\s+(?:a\s+)?(?:message\s+)?to\s+(?:the\s+)?(all staff|everyone|all managers?|managers?|all workers?|workers?|[a-z][a-z .'-]{1,59})\s*(?:that|saying|:|-)\s*(.+)$/i.exec(String(question || '').trim());
  if (!match) return null;
  if (ctx.user.role !== 'boss') return { answer: 'Only the boss can send messages. Use “Send a question to the boss” to ask for help.' };
  const destination = match[1].trim().toLowerCase(), message = text(match[2], 1200); need(message, 'Write the message after the recipient');
  let target = '', recipient = null;
  if (['all staff', 'everyone'].includes(destination)) target = 'all';
  else if (destination.includes('manager')) target = 'manager';
  else if (destination.includes('worker')) target = 'worker';
  else recipient = mine(db.users, ctx).find(u => u.active && u.role !== 'boss' && u.name.toLowerCase() === destination);
  if (!target && !recipient) return { answer: `I could not find an active staff member named “${match[1].trim()}”. Use their exact name, or say managers, workers, or everyone.` };
  const entry = { id: id(), shopId: ctx.shop.id, subject: 'Message from the boss', message, target, recipientId: recipient?.id || '', recipientName: recipient?.name || '', at: Date.now(), by: ctx.user.name, byId: ctx.user.id, readBy: { [ctx.user.id]: Date.now() } };
  db.messages.push(entry); log(ctx, `Business Boss AI sent a ${recipient ? `direct message to ${recipient.name}` : `${target} announcement`}`);
  return { action: 'message_sent', answer: `Message sent to ${recipient ? recipient.name : target === 'all' ? 'everyone' : `all ${target}s`}.` };
}
async function businessAssistant(ctx, question, history = []) {
  const command = aiMessageCommand(ctx, question); if (command) return { ai: false, ...command };
  const products = mine(db.products, ctx).filter(p => !p.archived).slice(0, 80).map(p => `${p.name}: ${ctx.shop.currency} ${(p.price / 100).toFixed(2)}${p.stock === null ? '' : `, stock ${p.stock}`}`).join('\n');
  const today = businessDay(ctx.shop); const own = ctx.user.role === 'worker' ? db.txns.filter(t => t.shopId === ctx.shop.id && t.byId === ctx.user.id && t.day === today) : [];
  const sales = ctx.user.role === 'boss' ? mine(db.txns, ctx).filter(t => t.type === 'sale' && t.status === 'completed' && t.day === today) : own;
  const low = mine(db.products, ctx).filter(p => !p.archived && p.stock !== null && p.stock <= (Number.isInteger(p.minStock) ? p.minStock : 5)).map(p => p.name).slice(0, 12);
  const openCredits = ctx.user.role === 'worker' ? 0 : mine(db.credits, ctx).filter(c => c.status === 'open').length;
  const facts = `Business: ${ctx.shop.name}\nUser role: ${ctx.user.role}\nToday: ${today}\nVisible sale count today: ${sales.length}\nVisible sales total: ${ctx.shop.currency} ${(sales.reduce((n, t) => n + t.total, 0) / 100).toFixed(2)}\nOpen credit records visible: ${openCredits}\nLow stock products: ${low.join(', ') || 'None'}\nProducts:\n${products || 'No products recorded.'}`;
  if (!process.env.NVIDIA_API_KEY) return { ai: false, answer: `AI is not configured on the server. I can still show store information: ${facts.replace(/\n/g, '; ')}` };
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 25000);
  try {
    const prior = (Array.isArray(history) ? history : []).slice(-8).map(row => ({ role: row?.role === 'assistant' ? 'assistant' : 'user', content: text(row?.content, 1200) })).filter(row => row.content);
    const response = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', { method: 'POST', signal: controller.signal, headers: { Authorization: `Bearer ${process.env.NVIDIA_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ model: process.env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-bolt-e4b', temperature: .25, max_tokens: 1100, messages: [{ role: 'system', content: 'You are MAT Business Boss AI, a practical, professional business operations assistant. Answer business questions clearly and help the user work inside this store. Use only the store facts provided for store-specific claims. Never invent records, money, customers, staff information, legal advice, or actions you did not perform. Respect the user role: workers must not receive confidential business-wide totals, other staff data, customer records, or product cost data. For general business advice, be clear it is guidance, not professional legal, tax, or financial advice. Give an actionable answer with short headings and plain text. Do not use markdown tables.' }, ...prior, { role: 'user', content: `${facts}\n\nCurrent question: ${question}` }] }) });
    const json = await response.json().catch(() => ({})); const answer = text(json?.choices?.[0]?.message?.content, 7000);
    if (!response.ok || !answer) throw new Error('AI provider unavailable'); return { ai: true, answer };
  } catch { return { ai: false, answer: 'Business Boss AI is temporarily unavailable. Check the NVIDIA_API_KEY and model in the server environment, then try again.' }; }
  finally { clearTimeout(timer); }
}
function storeHealthReport(ctx) {
  const since = Date.now() - 24 * 60 * 60e3;
  const sales = mine(db.txns, ctx).filter(t => t.type === 'sale' && t.at >= since);
  const voids = sales.filter(t => t.status === 'voided');
  const priceOverrides = sales.flatMap(t => t.items || []).filter(i => i.priceOverridden);
  const lowStock = mine(db.products, ctx).filter(p => !p.archived && p.stock !== null && p.stock <= (Number.isInteger(p.minStock) ? p.minStock : 5));
  const today = businessDay(ctx.shop);
  const overdueCredits = mine(db.credits, ctx).filter(c => c.status === 'open' && c.due < today);
  const findings = [];
  if (voids.length >= 3) findings.push({ level: 'review', title: 'Repeated voided sales', detail: `${voids.length} sales were voided in the last 24 hours. Review the protected audit trail and recorded reasons.` });
  if (priceOverrides.length >= 3) findings.push({ level: 'review', title: 'Multiple price overrides', detail: `${priceOverrides.length} sale lines used an authorized changed price in the last 24 hours. Confirm discounts and approvals.` });
  if (overdueCredits.length) findings.push({ level: 'action', title: 'Overdue credit', detail: `${overdueCredits.length} credit record${overdueCredits.length === 1 ? '' : 's'} are overdue and need follow-up.` });
  if (lowStock.length) findings.push({ level: 'action', title: 'Low stock', detail: `${lowStock.length} product${lowStock.length === 1 ? '' : 's'} are at or below their reorder level.` });
  return { checkedAt: Date.now(), findings, summary: findings.length ? `${findings.length} store health item${findings.length === 1 ? '' : 's'} need review.` : 'No high-priority record patterns were detected.' };
}

/* ---------- attempt limits (stops password and PIN guessing) ---------- */
const tries = new Map();
function guard(key) {
  const t = tries.get(key);
  need(!t || t.n < 5 || Date.now() > t.until, 'Too many wrong attempts. Wait 15 minutes and try again.', 429);
  if (t && t.n >= 5) tries.delete(key);
}
function strike(key) {
  const t = tries.get(key) || { n: 0 };
  t.n++; t.until = Date.now() + 15 * 60e3; tries.set(key, t);
}

/* ---------- shop time ---------- */
function localParts(ts, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(ts)).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const minutes = hm => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3));
// Shops that close after midnight (before 06:00) keep those sales on the previous business day.
const overnight = shop => minutes(shop.closingTime) < 360;
function businessDay(shop, ts = Date.now()) {
  return localParts(ts - (overnight(shop) ? minutes(shop.closingTime) * 60e3 : 0), shop.timezone).date;
}
function isClosed(shop, day) {
  const today = businessDay(shop);
  if (day < today) return true;
  if (day > today || overnight(shop)) return false;
  return localParts(Date.now(), shop.timezone).time >= shop.closingTime;
}
function pendingDays(shop) {
  const days = new Set(db.txns.filter(t => t.shopId === shop.id).map(t => t.day));
  days.add(businessDay(shop));
  return [...days].filter(d => isClosed(shop, d) && !shop.reviewed.includes(d)).sort();
}

/* ---------- photos ---------- */
function savePhoto(shopId, dataUrl) {
  if (!dataUrl) return null;
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  need(m, 'Photo format not supported');
  const buf = Buffer.from(m[1], 'base64');
  need(buf.length < 1.5e6 && buf[0] === 0xff && buf[1] === 0xd8, 'Photo is too large or damaged');
  const name = `${shopId}-${id()}.jpg`;
  fs.writeFileSync(path.join(PHOTOS, name), buf);
  return name;
}

/* ---------- views: only send what each role may see ---------- */
const publicUser = u => ({ id: u.id, role: u.role, name: u.name, username: u.username, active: u.active, hasPin: !!u.pin });
const publicShop = s => {
  const { reviewed, counters, ...rest } = s;
  return rest;
};
const publicProduct = (ctx, product) => {
  if (ctx.user.role === 'boss') return product;
  const { costPrice, ...safe } = product;
  return safe;
};
const mine = (list, ctx) => list.filter(x => x.shopId === ctx.shop.id);
function log(ctx, action) {
  db.log.push({ shopId: ctx.shop.id, at: Date.now(), byId: ctx.user.id, by: ctx.user.name, role: ctx.user.role, action });
}
function movement(ctx, product, change, reason, reference = '') {
  if (product.stock === null || !change) return;
  db.inventory.push({ id: id(), shopId: ctx.shop.id, productId: product.id, product: product.name, change, after: product.stock, reason: text(reason, 120), reference, at: Date.now(), byId: ctx.user.id, by: ctx.user.name });
}

/* ---------- sales logic ---------- */
function buildItems(ctx, items, type) {
  need(Array.isArray(items) && items.length > 0 && items.length <= 200, 'Add at least one item');
  return items.map(i => {
    const qty = Number(i.qty);
    need(Number.isInteger(qty) && qty > 0 && qty <= 100000, 'Quantity must be a whole number above 0');
    // A custom item deliberately has no product ID: it appears on the document
    // but cannot change stock for a catalogue product that was not selected.
    if (!text(i.productId, 60)) {
      need(['sale', 'invoice'].includes(type), 'Custom items can only be used on receipts or invoices');
      const name = text(i.name, 100);
      need(name, 'Enter a name for each custom item');
      need(i.price !== undefined && i.price !== null && i.price !== '', 'Enter a price for each custom item');
      return { productId: '', code: '', name, price: money(i.price, 'Custom item price'), cataloguePrice: null, costPrice: null, priceOverridden: false, customItem: true, qty };
    }
    const p = mine(db.products, ctx).find(x => x.id === i.productId && !x.archived);
    need(p, 'A product in the cart no longer exists');
    const hasOverride = i.price !== undefined && i.price !== null && i.price !== '';
    const canOverride = ctx.user.role === 'boss' || (ctx.user.role === 'manager' && ctx.shop.managerCanPrice);
    need(!hasOverride || canOverride, 'You are not allowed to change a product price', 403);
    const price = hasOverride ? money(i.price, 'Line price') : p.price;
    // Preserve the exact authorized price on the document, even if the
    // catalogue price changes later. An override never changes the catalogue.
    return { productId: p.id, code: p.code, name: p.name, price, cataloguePrice: p.price, costPrice: Number.isInteger(p.costPrice) && p.costPrice > 0 ? p.costPrice : null, priceOverridden: hasOverride && price !== p.price, qty };
  });
}
function takeStock(ctx, items, reason = 'Sale completed', reference = '') {
  const wanted = {};
  items.filter(i => i.productId).forEach(i => wanted[i.productId] = (wanted[i.productId] || 0) + i.qty);
  const list = Object.entries(wanted).map(([pid, q]) => [mine(db.products, ctx).find(p => p.id === pid), q]);
  list.forEach(([p, q]) => need(!p || p.stock === null || p.stock >= q, p && `Only ${p.stock} of "${p.name}" left in stock`));
  list.forEach(([p, q]) => { if (p && p.stock !== null) { p.stock -= q; movement(ctx, p, -q, reason, reference); } });
}
function totals(ctx, items, discountInput) {
  const subtotal = items.reduce((a, i) => a + i.price * i.qty, 0);
  const discount = discountInput ? money(discountInput, 'Discount') : 0;
  need(!discount || ctx.user.role === 'boss' || (ctx.user.role === 'manager' && ctx.shop.managerCanDiscount), 'You are not allowed to give discounts', 403);
  need(discount <= subtotal, 'Discount is bigger than the total');
  const tax = Math.round((subtotal - discount) * ctx.shop.taxRate / 100);
  return { subtotal, discount, tax, taxRate: ctx.shop.taxRate, total: subtotal - discount + tax };
}
const PREFIX = { sale: 'RCT', invoice: 'INV', process: 'ORD', check: 'CHK' };
function addTxn(ctx, type, fields) {
  const n = ctx.shop.counters[type] = (ctx.shop.counters[type] || 0) + 1;
  const t = {
    id: id(), shopId: ctx.shop.id, type, no: `${PREFIX[type]}-${String(n).padStart(5, '0')}`,
    status: { sale: 'completed', invoice: 'unpaid', process: 'open', check: 'checked' }[type],
    at: Date.now(), day: businessDay(ctx.shop), byId: ctx.user.id, by: ctx.user.name, role: ctx.user.role, ...fields
  };
  db.txns.push(t);
  return t;
}

function report(ctx, from, to) {
  const list = mine(db.txns, ctx).filter(t => t.day >= from && t.day <= to);
  const sales = list.filter(t => t.type === 'sale' && t.status === 'completed');
  const group = (rows, key, val) => rows.reduce((o, r) => {
    const k = key(r); o[k] = o[k] || { name: k, count: 0, total: 0 };
    o[k].count += val(r)[0]; o[k].total += val(r)[1]; return o;
  }, {});
  const sorted = o => Object.values(o).sort((a, b) => b.total - a.total);
  return {
    from, to, txns: list.slice().reverse(),
    total: sales.reduce((a, t) => a + t.total, 0),
    discounts: sales.reduce((a, t) => a + t.discount, 0),
    tax: sales.reduce((a, t) => a + t.tax, 0),
    saleCount: sales.length,
    itemCount: sales.reduce((a, t) => a + t.items.reduce((b, i) => b + i.qty, 0), 0),
    voided: list.filter(t => t.status === 'voided').length,
    checks: list.filter(t => t.type === 'check').length,
    byStaff: sorted(group(sales, t => t.by, t => [1, t.total])),
    byPayment: sorted(group(sales, t => t.payment, t => [1, t.total])),
    byProduct: sorted(group(sales.flatMap(t => t.items), i => i.name, i => [i.qty, i.qty * i.price])),
    activity: mine(db.log, ctx).filter(l => { const d = businessDay(ctx.shop, l.at); return d >= from && d <= to; }).reverse()
  };
}

/* ---------- API ---------- */
const routes = [];
// access: 'public', 'any' (signed in), 'lead' (boss or manager), 'boss', 'records' (boss + password re-entered)
const route = (method, url, access, fn) => routes.push({ method, parts: url.split('/'), access, fn });

function startSession(res, req, user) {
  const token = crypto.randomBytes(32).toString('hex');
  db.sessions[sha(token)] = { userId: user.id, expires: Date.now() + 14 * 864e5, unlockedUntil: 0 };
  setCookie(res, req, token, 14 * 86400);
}
function setCookie(res, req, token, age) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  res.setHeader('Set-Cookie', `mat=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${secure}`);
}
const endSessions = (userId, except) => {
  for (const [k, s] of Object.entries(db.sessions)) if (s.userId === userId && k !== except) delete db.sessions[k];
};

function shopSettings(b) {
  need(/^([01]\d|2[0-3]):[0-5]\d$/.test(b.closingTime || ''), 'Choose a closing time');
  try { new Intl.DateTimeFormat('en', { timeZone: b.timezone }); } catch { throw new Fail('Unknown time zone'); }
  need(b.timezone, 'Unknown time zone');
  const taxRate = Number(b.taxRate || 0);
  need(taxRate >= 0 && taxRate <= 100, 'Tax must be between 0 and 100');
  const creditReminderMinutes = Number(b.creditReminderMinutes || 120);
  need(Number.isInteger(creditReminderMinutes) && creditReminderMinutes >= 1 && creditReminderMinutes <= 1440, 'Credit reminder interval must be between 1 and 1440 minutes');
  need(text(b.name), 'Business name is required');
  return {
    name: text(b.name, 80), closingTime: b.closingTime, timezone: b.timezone, taxRate,
    creditReminderMinutes,
    currency: text(b.currency, 6) || '$', address: text(b.address, 160), phone: text(b.phone, 40),
    footer: text(b.footer, 160)
  };
}

route('POST', '/api/register', 'public', async ({ b, res, req }) => {
  const email = text(b.email, 120).toLowerCase();
  need(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email), 'Enter a valid business email');
  need(!db.shops.some(s => s.email === email), 'That email already has an account. Sign in instead.');
  need(text(b.ownerName), 'Your name is required');
  const settings = shopSettings(b);
  checkPassword(b.password); checkPin(b.pin);
  let code; do code = 'MAT-' + randomCode(6); while (db.shops.some(s => s.code === code));
  const shop = { id: id(), code, email, ...settings, locked: false, managerCanAdd: true, managerCanPrice: false, managerCanDiscount: false, reviewed: [], counters: {}, createdAt: Date.now() };
  // Do not ask for a report about the registration day if it is already past closing.
  if (isClosed(shop, businessDay(shop))) shop.reviewed.push(businessDay(shop));
  const user = { id: id(), shopId: shop.id, role: 'boss', name: text(b.ownerName, 60), username: '', pass: hash(b.password), pin: hash(b.pin), active: true };
  db.shops.push(shop); db.users.push(user);
  startSession(res, req, user);
  // Registration must be all-or-nothing. Without this guard, a disk error
  // could leave an in-memory account behind and make a retry look duplicated.
  try { await save(); }
  catch {
    db.shops = db.shops.filter(s => s.id !== shop.id);
    db.users = db.users.filter(u => u.id !== user.id);
    endSessions(user.id);
    throw new Fail('Your account could not be saved. Please retry in a moment.', 503);
  }
  return { shopCode: code, _persisted: true };
});

function findAccount(b) {
  const key = text(b.shop, 120).toLowerCase();
  const username = text(b.username, 40).toLowerCase();
  const shop = db.shops.find(s => s.email === key || s.code.toLowerCase() === key);
  const user = shop && db.users.find(u => u.shopId === shop.id && u.active && (username ? u.username === username : u.role === 'boss'));
  return { user, limit: `${shop ? shop.id : key}|${user ? user.id : username}` };
}
route('POST', '/api/login', 'public', ({ b, res, req }) => {
  const { user, limit } = findAccount(b);
  guard('login|' + limit);
  if (!user || !verify(b.password, user.pass)) { strike('login|' + limit); throw new Fail('Wrong shop, username or password', 401); }
  tries.delete('login|' + limit);
  startSession(res, req, user);
  return {};
});
route('POST', '/api/recover', 'public', ({ b }) => {
  const { user, limit } = findAccount(b);
  guard('pin|' + limit);
  checkPassword(b.password);
  if (!user || user.role === 'worker' || !verify(b.pin, user.pin)) {
    strike('pin|' + limit);
    throw new Fail('Details or PIN are wrong. Workers must ask the boss to reset their password.', 401);
  }
  user.pass = hash(b.password);
  tries.delete('pin|' + limit); tries.delete('login|' + limit);
  endSessions(user.id);
  log({ shop: { id: user.shopId }, user }, 'Reset password with recovery PIN');
  return {};
});
route('POST', '/api/logout', 'any', ({ ctx, res, req }) => { delete db.sessions[ctx.key]; setCookie(res, req, '', 0); return {}; });

route('GET', '/api/me', 'any', ({ ctx }) => ({
  user: publicUser(ctx.user), shop: publicShop(ctx.shop),
  pendingDays: ctx.user.role === 'boss' ? pendingDays(ctx.shop) : [],
  today: businessDay(ctx.shop),
  unlocked: ctx.user.role === 'boss' && ctx.session.unlockedUntil > Date.now()
}));

// The dashboard deliberately derives its totals from transactions every time.
// That keeps the cards truthful even after a void, a stock correction, or an
// invoice is completed later.
route('GET', '/api/dashboard', 'any', ({ ctx }) => {
  const today = businessDay(ctx.shop);
  const ownOnly = ctx.user.role === 'worker';
  const sales = mine(db.txns, ctx).filter(t => t.type === 'sale' && t.status === 'completed' && t.day === today && (!ownOnly || t.byId === ctx.user.id));
  const visibleActivity = mine(db.log, ctx).filter(l => !ownOnly || l.byId === ctx.user.id || (!l.byId && l.by === ctx.user.name));
  const stock = mine(db.products, ctx).filter(p => !p.archived);
  const staff = mine(db.users, ctx).filter(u => u.active && u.role !== 'boss');
  const pending = mine(db.txns, ctx).filter(t => (t.type === 'process' && t.status === 'open') || (t.type === 'invoice' && t.status === 'unpaid'));
  return {
    today,
    status: isClosed(ctx.shop, today) ? 'READY FOR REVIEW' : 'OPEN',
    salesTotal: sales.reduce((sum, t) => sum + t.total, 0),
    transactions: sales.length,
    itemsSold: sales.reduce((sum, t) => sum + t.items.reduce((n, item) => n + item.qty, 0), 0),
    productCount: stock.length,
    lowStock: stock.filter(p => p.stock !== null && p.stock <= (Number.isInteger(p.minStock) ? p.minStock : 5)).map(p => publicProduct(ctx, p)),
    staffCount: staff.length,
    customerCount: ownOnly ? 0 : mine(db.customers, ctx).filter(c => !c.archived).length,
    pendingCount: ownOnly ? 0 : pending.length,
    topProducts: Object.values(sales.flatMap(t => t.items).reduce((out, item) => {
      const row = out[item.productId] || (out[item.productId] = { name: item.name, quantity: 0, total: 0 });
      row.quantity += item.qty; row.total += item.qty * item.price; return out;
    }, {})).sort((a, b) => b.total - a.total).slice(0, 5),
    recent: sales.slice().sort((a, b) => b.at - a.at).slice(0, 5),
    activity: visibleActivity.slice().sort((a, b) => b.at - a.at).slice(0, 6)
  };
});

route('POST', '/api/account', 'any', ({ ctx, b }) => {
  const key = 'own|' + ctx.user.id; guard(key);
  if (!verify(b.current, ctx.user.pass)) { strike(key); throw new Fail('Current password is wrong'); }
  if (b.pin) { need(ctx.user.role !== 'worker', 'Workers do not have a recovery PIN', 403); checkPin(b.pin); }
  if (b.password) checkPassword(b.password);
  need(b.pin || b.password, 'Enter a new password or PIN');
  if (b.password) { ctx.user.pass = hash(b.password); endSessions(ctx.user.id, ctx.key); }
  if (b.pin) ctx.user.pin = hash(b.pin);
  log(ctx, 'Changed own sign-in details');
  return {};
});

/* products */
function productFields(ctx, b, old) {
  const name = text(b.name, 100);
  need(name, 'Product name is required');
  const stock = b.stock === '' || b.stock === null || b.stock === undefined ? null : Number(b.stock);
  need(stock === null || (Number.isInteger(stock) && stock >= 0), 'Stock must be a whole number');
  const minStock = b.minStock === '' || b.minStock === null || b.minStock === undefined ? 5 : Number(b.minStock);
  need(Number.isInteger(minStock) && minStock >= 0 && minStock <= 1000000, 'Low-stock level must be a whole number');
  const barcode = text(b.barcode, 60);
  need(!barcode || !mine(db.products, ctx).some(p => !p.archived && p !== old && p.barcode === barcode), 'Another product already uses that barcode');
  const sku = text(b.sku, 60).toUpperCase();
  need(!sku || !mine(db.products, ctx).some(p => !p.archived && p !== old && p.sku === sku), 'Another product already uses that SKU');
  const costPrice = ctx.user.role === 'boss' && b.costPrice !== '' && b.costPrice !== undefined ? money(b.costPrice, 'Cost price') : (old?.costPrice || 0);
  return { name, sku, price: money(b.price, 'Price'), costPrice, stock, minStock, category: text(b.category, 40), brand: text(b.brand, 60), description: text(b.description, 500), barcode };
}
route('GET', '/api/products', 'any', ({ ctx }) => mine(db.products, ctx).filter(p => !p.archived).map(p => publicProduct(ctx, p)));
// Public QR lookup deliberately returns only customer-safe information. It
// never exposes stock, cost, staff, sales, customer, or shop-management data.
route('GET', '/api/public/products/:code', 'public', ({ params }) => {
  const code = text(params.code, 60).toUpperCase();
  const product = db.products.find(p => !p.archived && p.code === code);
  need(product, 'This product code was not found', 404);
  const shop = db.shops.find(s => s.id === product.shopId);
  need(shop, 'This product is unavailable', 404);
  return { business: shop.name, currency: shop.currency, name: product.name, price: product.price, description: product.description || '', brand: product.brand || '', sku: product.sku || '', photoData: product.photoData || '' };
});
route('POST', '/api/products', 'lead', ({ ctx, b }) => {
  need(ctx.user.role === 'boss' || ctx.shop.managerCanAdd, 'The boss has not allowed managers to add products', 403);
  const fields = productFields(ctx, b);
  let code; do code = randomCode(8); while (db.products.some(p => p.code === code));
  // Keep a compressed image with the product record so it survives Vercel
  // restarts. The old file name is retained only for existing local installs.
  const p = { id: id(), shopId: ctx.shop.id, code, ...fields, photo: savePhoto(ctx.shop.id, b.photoData), photoData: inlineCustomerPhoto(b.photoData), archived: false, createdBy: ctx.user.name, createdAt: Date.now() };
  db.products.push(p);
  if (p.stock !== null && p.stock > 0) movement(ctx, p, p.stock, 'Opening stock');
  log(ctx, `Added product "${p.name}" at ${(p.price / 100).toFixed(2)}`);
  return publicProduct(ctx, p);
});
route('PUT', '/api/products/:id', 'lead', ({ ctx, b, params }) => {
  const p = mine(db.products, ctx).find(x => x.id === params.id && !x.archived);
  need(p, 'Product not found', 404);
  const f = productFields(ctx, b, p);
  if (f.price !== p.price) {
    need(ctx.user.role === 'boss' || ctx.shop.managerCanPrice, 'Only the boss can change a price', 403);
    log(ctx, `Changed price of "${p.name}" from ${(p.price / 100).toFixed(2)} to ${(f.price / 100).toFixed(2)}`);
  }
  if (f.stock !== p.stock) {
    const previous = p.stock;
    log(ctx, `Changed stock of "${f.name}" from ${previous ?? 'not tracked'} to ${f.stock ?? 'not tracked'}`);
    // A switch from untracked stock establishes a new baseline, rather than
    // pretending a historical stock movement happened.
    if (previous !== null && f.stock !== null) { p.stock = f.stock; movement(ctx, p, f.stock - previous, 'Manual stock adjustment'); }
  }
  if (f.name !== p.name) log(ctx, `Renamed "${p.name}" to "${f.name}"`);
  const photo = b.photoData ? savePhoto(ctx.shop.id, b.photoData) : (b.removePhoto ? null : p.photo);
  const photoData = b.photoData ? inlineCustomerPhoto(b.photoData) : (b.removePhoto ? '' : (p.photoData || ''));
  if (photo !== p.photo) log(ctx, `Changed photo of "${f.name}"`);
  Object.assign(p, f, { photo, photoData });
  return publicProduct(ctx, p);
});
route('DELETE', '/api/products/:id', 'boss', ({ ctx, params }) => {
  const p = mine(db.products, ctx).find(x => x.id === params.id);
  need(p, 'Product not found', 404);
  p.archived = true; log(ctx, `Removed product "${p.name}"`);
  return {};
});
route('POST', '/api/products/:id/adjust-stock', 'lead', ({ ctx, b, params }) => {
  need(ctx.user.role === 'boss' || ctx.shop.managerCanAdd, 'The boss has not allowed managers to adjust stock', 403);
  const product = mine(db.products, ctx).find(p => p.id === params.id && !p.archived);
  need(product, 'Product not found', 404);
  need(product.stock !== null, 'Turn on stock tracking for this product before adjusting it');
  const change = Number(b.change);
  need(Number.isInteger(change) && change !== 0 && Math.abs(change) <= 1000000, 'Enter a whole stock adjustment');
  need(product.stock + change >= 0, `This would leave ${product.name} below zero stock`);
  const reason = text(b.reason, 120); need(reason, 'Give a reason for this stock adjustment');
  product.stock += change; movement(ctx, product, change, reason);
  log(ctx, `Adjusted stock of "${product.name}" by ${change > 0 ? '+' : ''}${change}: ${reason}`);
  return publicProduct(ctx, product);
});
route('POST', '/api/products/import', 'lead', ({ ctx, b }) => {
  need(ctx.user.role === 'boss' || ctx.shop.managerCanAdd, 'The boss has not allowed managers to add products', 403);
  need(Array.isArray(b.rows) && b.rows.length > 0 && b.rows.length <= 300, 'Upload 1 to 300 product rows');
  const staged = [];
  const stagedSkus = new Set(), stagedBarcodes = new Set();
  b.rows.forEach((row, index) => {
    try {
      const fields = productFields(ctx, row || {});
      if (fields.sku) { need(!stagedSkus.has(fields.sku), `Duplicate SKU in row ${index + 1}`); stagedSkus.add(fields.sku); }
      if (fields.barcode) { need(!stagedBarcodes.has(fields.barcode), `Duplicate barcode in row ${index + 1}`); stagedBarcodes.add(fields.barcode); }
      staged.push(fields);
    } catch (e) { throw new Fail(`Row ${index + 1}: ${e.message}`, e.status || 400); }
  });
  const created = staged.map(fields => {
    let code; do code = randomCode(8); while (db.products.some(p => p.code === code));
    const product = { id: id(), shopId: ctx.shop.id, code, ...fields, photo: null, archived: false, createdBy: ctx.user.name, createdAt: Date.now() };
    db.products.push(product); if (product.stock !== null && product.stock > 0) movement(ctx, product, product.stock, 'Imported opening stock'); return publicProduct(ctx, product);
  });
  log(ctx, `Imported ${created.length} products from CSV`); return { created };
});

/* customers and inventory */
function customerFields(b) {
  const name = text(b.name, 80);
  need(name, 'Customer name is required');
  return { name, phone: text(b.phone, 40), email: text(b.email, 120).toLowerCase(), address: text(b.address, 180), notes: text(b.notes, 400) };
}
function inlineCustomerPhoto(value) {
  const photo = String(value || '');
  if (!photo) return '';
  need(photo.length <= 250000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(photo), 'Customer picture is not valid');
  return photo;
}
function customerForTransaction(ctx, b) {
  const customerId = text(b.customerId, 40);
  if (customerId) {
    const customer = mine(db.customers, ctx).find(c => c.id === customerId && !c.archived);
    need(customer, 'Customer not found', 404); return customer;
  }
  const name = text(b.customer, 80);
  if (!name) return null;
  const contact = text(b.customerContact, 80);
  const key = (contact || name).toLowerCase();
  let customer = mine(db.customers, ctx).find(c => !c.archived && (c.phone.toLowerCase() === key || c.email.toLowerCase() === key || (!contact && c.name.toLowerCase() === key)));
  if (!customer) {
    customer = { id: id(), shopId: ctx.shop.id, name, phone: contact, email: '', address: '', notes: '', createdAt: Date.now(), createdBy: ctx.user.name, archived: false };
    db.customers.push(customer); log(ctx, `Added customer "${customer.name}" from a sale`);
  }
  return customer;
}
route('GET', '/api/customers', 'lead', ({ ctx, query }) => {
  const q = text(query.get('q'), 80).toLowerCase();
  return mine(db.customers, ctx).filter(c => !c.archived && (!q || [c.name, c.phone, c.email].join(' ').toLowerCase().includes(q))).map(c => {
    const sales = mine(db.txns, ctx).filter(t => t.customerId === c.id && t.type === 'sale' && t.status === 'completed');
    return { ...c, salesCount: sales.length, totalSpent: sales.reduce((sum, t) => sum + t.total, 0), lastPurchase: sales.reduce((last, t) => Math.max(last, t.at), 0) };
  }).sort((a, b) => b.lastPurchase - a.lastPurchase || a.name.localeCompare(b.name));
});
route('POST', '/api/customers', 'lead', ({ ctx, b }) => {
  const fields = customerFields(b);
  const duplicate = mine(db.customers, ctx).find(c => !c.archived && ((fields.email && c.email === fields.email) || (fields.phone && c.phone === fields.phone)));
  need(!duplicate, 'A customer already uses that email or phone');
  const customer = { id: id(), shopId: ctx.shop.id, ...fields, photoData: inlineCustomerPhoto(b.photoData), archived: false, createdAt: Date.now(), createdBy: ctx.user.name };
  db.customers.push(customer); log(ctx, `Added customer "${customer.name}"`); return customer;
});
route('PUT', '/api/customers/:id', 'lead', ({ ctx, b, params }) => {
  const customer = mine(db.customers, ctx).find(c => c.id === params.id && !c.archived);
  need(customer, 'Customer not found', 404);
  const fields = customerFields(b);
  const duplicate = mine(db.customers, ctx).find(c => c !== customer && !c.archived && ((fields.email && c.email === fields.email) || (fields.phone && c.phone === fields.phone)));
  need(!duplicate, 'A customer already uses that email or phone');
  Object.assign(customer, fields, { updatedAt: Date.now(), updatedBy: ctx.user.name });
  if (b.removePhoto) customer.photoData = '';
  else if (b.photoData) customer.photoData = inlineCustomerPhoto(b.photoData);
  log(ctx, `Updated customer "${customer.name}"`); return customer;
});
route('DELETE', '/api/customers/:id', 'boss', ({ ctx, params }) => {
  const customer = mine(db.customers, ctx).find(c => c.id === params.id && !c.archived);
  need(customer, 'Customer not found', 404);
  customer.archived = true; customer.archivedAt = Date.now(); customer.archivedBy = ctx.user.name;
  log(ctx, `Archived customer "${customer.name}"`); return {};
});
route('GET', '/api/inventory', 'lead', ({ ctx, query }) => {
  const productId = text(query.get('productId'), 40);
  return mine(db.inventory, ctx).filter(m => !productId || m.productId === productId).sort((a, b) => b.at - a.at).slice(0, 500);
});

/* credit agreements: AI drafts are review-required and never legal advice */
route('GET', '/api/agreements', 'lead', ({ ctx }) => mine(db.agreements, ctx).slice().reverse().map(a => ({ ...a, signatureUrl: a.signature ? `/photos/${a.signature}` : '' })));
route('GET', '/api/agreements/ai-status', 'lead', () => ({ configured: Boolean(process.env.NVIDIA_API_KEY), provider: 'NVIDIA NIM', model: process.env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-bolt-e4b' }));
route('POST', '/api/agreements/draft', 'lead', async ({ ctx, b }) => creditDraft(ctx, b));
route('POST', '/api/agreements', 'lead', ({ ctx, b }) => {
  const customer = text(b.customer, 80), item = text(b.item, 120), due = text(b.due, 30), terms = professionalAgreement(b.terms);
  const amount = money(b.amount, 'Credit amount');
  need(customer && item && due && terms, 'Customer, item, due date, and reviewed agreement are required');
  // Vercel's local files can disappear between requests. Keep the compact
  // customer signature with the signed agreement so it can always be printed
  // from Firestore on another device or serverless instance.
  const signatureData = String(b.signatureData || '');
  need(signatureData.length <= 250000, 'Customer signature is too large. Please clear it and sign again.');
  const signature = savePhoto(ctx.shop.id, signatureData);
  need(signature, 'Customer signature is required before saving');
  const agreement = { id: id(), shopId: ctx.shop.id, no: `AGR-${String((ctx.shop.counters.agreement = (ctx.shop.counters.agreement || 0) + 1)).padStart(5, '0')}`, customer, item, amount, due, terms, signature, signatureData, at: Date.now(), by: ctx.user.name, companySigner: ctx.shop.name };
  db.agreements.push(agreement); log(ctx, `Saved signed credit agreement ${agreement.no} for ${customer}`);
  return { ...agreement, signatureUrl: `/photos/${signature}` };
});
route('POST', '/api/agreements/:id/settle', 'boss', ({ ctx, params }) => {
  const agreement = mine(db.agreements, ctx).find(a => a.id === params.id);
  need(agreement, 'Agreement not found', 404);
  need(agreement.status !== 'met', 'This agreement is already marked as met');
  agreement.status = 'met'; agreement.metAt = Date.now(); agreement.metBy = ctx.user.name;
  log(ctx, `Marked agreement ${agreement.no} as met`); return agreement;
});
route('DELETE', '/api/agreements/:id', 'boss', ({ ctx, params }) => {
  const index = db.agreements.findIndex(a => a.shopId === ctx.shop.id && a.id === params.id);
  need(index >= 0, 'Agreement not found', 404);
  const [agreement] = db.agreements.splice(index, 1); log(ctx, `Deleted agreement ${agreement.no}`); return {};
});

/* credit collection and due-date reminders */
function creditView(c) {
  const paidAmount = Math.min(c.amount, Number.isInteger(c.paidAmount) ? c.paidAmount : (c.status === 'paid' ? c.amount : 0));
  return { ...c, paidAmount, balance: Math.max(0, c.amount - paidAmount), payments: Array.isArray(c.payments) ? c.payments : [] };
}
route('GET', '/api/credits', 'any', ({ ctx }) => mine(db.credits, ctx).filter(c => ctx.user.role !== 'worker' || c.byId === ctx.user.id).slice().reverse().map(creditView));
route('POST', '/api/credits', 'any', ({ ctx, b }) => {
  const customer = text(b.customer, 80), phone = text(b.phone, 40), item = text(b.item, 120), amount = money(b.amount, 'Credit amount');
  need(customer && phone && item, 'Customer name, phone number, and item are required');
  const due = text(b.due, 30) || businessDay(ctx.shop);
  need(/^\d{4}-\d{2}-\d{2}$/.test(due), 'Payment due date is not valid');
  const credit = { id: id(), shopId: ctx.shop.id, no: `CRD-${String((ctx.shop.counters.credit = (ctx.shop.counters.credit || 0) + 1)).padStart(5, '0')}`, customer, phone, item, amount, due, customerPhotoData: inlineCustomerPhoto(b.customerPhotoData), paidAmount: 0, payments: [], status: 'open', at: Date.now(), by: ctx.user.name, byId: ctx.user.id };
  db.credits.push(credit); log(ctx, `Recorded credit ${credit.no} for ${customer}; due ${due}`); return credit;
});
route('POST', '/api/credits/:id/payment', 'lead', ({ ctx, params, b }) => {
  const credit = mine(db.credits, ctx).find(c => c.id === params.id); need(credit, 'Credit record not found', 404);
  need(credit.status !== 'paid', 'This credit has already been paid');
  const amount = money(b.amount, 'Payment amount'); const previous = Number.isInteger(credit.paidAmount) ? credit.paidAmount : 0;
  need(amount > 0 && amount <= credit.amount - previous, 'Payment must be more than zero and no more than the remaining balance');
  const payment = { id: id(), amount, note: text(b.note, 240), at: Date.now(), by: ctx.user.name, payment: text(b.payment, 30) || 'Cash' };
  credit.payments = Array.isArray(credit.payments) ? credit.payments : []; credit.payments.push(payment); credit.paidAmount = previous + amount;
  if (credit.paidAmount >= credit.amount) { credit.status = 'paid'; credit.paidAt = payment.at; credit.paidBy = ctx.user.name; }
  log(ctx, `Recorded ${ctx.shop.currency} ${(amount / 100).toFixed(2)} payment for ${credit.no}${credit.status === 'paid' ? ' (fully paid)' : ''}`);
  return creditView(credit);
});
route('POST', '/api/credits/:id/settle', 'boss', ({ ctx, params }) => {
  const credit = mine(db.credits, ctx).find(c => c.id === params.id); need(credit, 'Credit record not found', 404);
  const outstanding = credit.amount - (Number.isInteger(credit.paidAmount) ? credit.paidAmount : 0);
  if (outstanding > 0) { credit.payments = Array.isArray(credit.payments) ? credit.payments : []; credit.payments.push({ id: id(), amount: outstanding, note: 'Marked fully paid by boss', at: Date.now(), by: ctx.user.name, payment: 'Cash' }); credit.paidAmount = credit.amount; }
  credit.status = 'paid'; credit.paidAt = Date.now(); credit.paidBy = ctx.user.name; log(ctx, `Marked credit ${credit.no} as paid`); return creditView(credit);
});
route('GET', '/api/credit-alerts', 'any', ({ ctx }) => {
  const today = businessDay(ctx.shop);
  // An account becomes overdue after its payment date has ended, not at the
  // beginning of the day on which it is still due.
  const credits = mine(db.credits, ctx).filter(c => c.status === 'open' && c.due < today && (ctx.user.role !== 'worker' || c.byId === ctx.user.id));
  const agreements = ctx.user.role === 'worker' ? [] : mine(db.agreements, ctx).filter(a => a.status !== 'met' && a.due < today);
  return { today, intervalMinutes: ctx.shop.creditReminderMinutes || 120, overdue: [...credits.map(c => ({ kind: 'credit', ...c })), ...agreements.map(a => ({ kind: 'agreement', ...a }))] };
});

/* operations: expenses, suppliers, cash, attendance, loss and team notices */
route('GET', '/api/expenses', 'lead', ({ ctx }) => mine(db.expenses, ctx).slice().sort((a, b) => b.at - a.at));
route('POST', '/api/expenses', 'lead', ({ ctx, b }) => {
  const amount = money(b.amount, 'Expense amount'), category = text(b.category, 60), description = text(b.description, 240), paidTo = text(b.paidTo, 100);
  need(category && description, 'Expense category and description are required'); const day = /^\d{4}-\d\d-\d\d$/.test(b.day || '') ? b.day : businessDay(ctx.shop);
  const entry = { id: id(), shopId: ctx.shop.id, amount, category, description, paidTo, receiptData: inlineCustomerPhoto(b.receiptData), day, at: Date.now(), by: ctx.user.name, byId: ctx.user.id };
  db.expenses.push(entry); log(ctx, `Recorded expense: ${category} (${ctx.shop.currency} ${(amount / 100).toFixed(2)})`); return entry;
});
route('DELETE', '/api/expenses/:id', 'boss', ({ ctx, params }) => { const i = db.expenses.findIndex(x => x.shopId === ctx.shop.id && x.id === params.id); need(i >= 0, 'Expense not found', 404); const [x] = db.expenses.splice(i, 1); log(ctx, `Deleted expense ${x.category}`); return {}; });
route('GET', '/api/suppliers', 'lead', ({ ctx }) => mine(db.suppliers, ctx).filter(x => !x.archived).slice().sort((a, b) => a.name.localeCompare(b.name)));
route('POST', '/api/suppliers', 'lead', ({ ctx, b }) => { const name = text(b.name, 100); need(name, 'Supplier name is required'); const entry = { id: id(), shopId: ctx.shop.id, name, phone: text(b.phone, 40), email: text(b.email, 120), address: text(b.address, 240), notes: text(b.notes, 500), at: Date.now(), by: ctx.user.name }; db.suppliers.push(entry); log(ctx, `Added supplier ${name}`); return entry; });
route('PUT', '/api/suppliers/:id', 'lead', ({ ctx, params, b }) => { const entry = mine(db.suppliers, ctx).find(x => x.id === params.id && !x.archived); need(entry, 'Supplier not found', 404); const name = text(b.name, 100); need(name, 'Supplier name is required'); Object.assign(entry, { name, phone: text(b.phone, 40), email: text(b.email, 120), address: text(b.address, 240), notes: text(b.notes, 500), updatedAt: Date.now() }); log(ctx, `Updated supplier ${name}`); return entry; });
route('DELETE', '/api/suppliers/:id', 'boss', ({ ctx, params }) => { const entry = mine(db.suppliers, ctx).find(x => x.id === params.id && !x.archived); need(entry, 'Supplier not found', 404); entry.archived = true; log(ctx, `Archived supplier ${entry.name}`); return {}; });
route('GET', '/api/attendance', 'any', ({ ctx }) => mine(db.attendance, ctx).filter(x => ctx.user.role !== 'worker' || x.userId === ctx.user.id).slice().sort((a, b) => b.clockIn - a.clockIn));
route('POST', '/api/attendance/clock-in', 'any', ({ ctx }) => { const day = businessDay(ctx.shop); let entry = mine(db.attendance, ctx).find(x => x.userId === ctx.user.id && x.day === day); need(!entry, 'You are already clocked in for today'); entry = { id: id(), shopId: ctx.shop.id, userId: ctx.user.id, user: ctx.user.name, role: ctx.user.role, day, clockIn: Date.now(), clockOut: null }; db.attendance.push(entry); log(ctx, `${ctx.user.name} clocked in`); return entry; });
route('POST', '/api/attendance/clock-out', 'any', ({ ctx }) => { const entry = mine(db.attendance, ctx).find(x => x.userId === ctx.user.id && !x.clockOut); need(entry, 'No open clock-in was found'); entry.clockOut = Date.now(); log(ctx, `${ctx.user.name} clocked out`); return entry; });
route('GET', '/api/cash-counts', 'boss', ({ ctx }) => mine(db.cashCounts, ctx).slice().sort((a, b) => b.at - a.at));
route('POST', '/api/cash-counts', 'any', ({ ctx, b }) => { const day = /^\d{4}-\d\d-\d\d$/.test(b.day || '') ? b.day : businessDay(ctx.shop); const actual = money(b.actual, 'Counted cash'); const expected = mine(db.txns, ctx).filter(t => t.type === 'sale' && t.status === 'completed' && t.day === day && t.payment === 'Cash').reduce((n, t) => n + t.total, 0); const entry = { id: id(), shopId: ctx.shop.id, day, expected, actual, difference: actual - expected, notes: text(b.notes, 300), at: Date.now(), by: ctx.user.name, byId: ctx.user.id }; db.cashCounts.push(entry); log(ctx, `Cash count for ${day}: ${ctx.shop.currency} ${(actual / 100).toFixed(2)}`); return entry; });
route('GET', '/api/losses', 'lead', ({ ctx }) => mine(db.losses, ctx).slice().sort((a, b) => b.at - a.at));
route('POST', '/api/losses', 'lead', ({ ctx, b }) => { const p = mine(db.products, ctx).find(x => x.id === text(b.productId, 60) && !x.archived); need(p, 'Choose a current product'); const qty = Number(b.qty); need(Number.isInteger(qty) && qty > 0, 'Quantity must be a whole number above zero'); need(p.stock === null || p.stock >= qty, `Only ${p.stock} of ${p.name} remains in stock`); if (p.stock !== null) { p.stock -= qty; movement(ctx, p, -qty, 'Loss or damage', 'LOSS'); } const entry = { id: id(), shopId: ctx.shop.id, productId: p.id, product: p.name, qty, reason: text(b.reason, 80) || 'Loss or damage', note: text(b.note, 300), at: Date.now(), by: ctx.user.name }; db.losses.push(entry); log(ctx, `Recorded ${qty} ${p.name} as ${entry.reason}`); return entry; });
route('GET', '/api/notices', 'any', ({ ctx }) => mine(db.notices, ctx).filter(x => !x.archived && (!x.target || x.target === 'all' || x.target === ctx.user.role)).slice().sort((a, b) => b.at - a.at));
route('POST', '/api/notices', 'boss', ({ ctx, b }) => { const message = text(b.message, 800); need(message, 'Write a message for the team'); const target = ['all', 'manager', 'worker'].includes(b.target) ? b.target : 'all'; const entry = { id: id(), shopId: ctx.shop.id, message, target, at: Date.now(), by: ctx.user.name }; db.notices.push(entry); log(ctx, `Sent a ${target} team notice`); return entry; });
route('DELETE', '/api/notices/:id', 'boss', ({ ctx, params }) => { const entry = mine(db.notices, ctx).find(x => x.id === params.id && !x.archived); need(entry, 'Notice not found', 404); entry.archived = true; log(ctx, 'Deleted a team notice'); return {}; });
function visibleMessage(ctx, message) {
  return message.byId === ctx.user.id || message.recipientId === ctx.user.id || message.target === 'all' || message.target === ctx.user.role;
}
function mailboxItem(ctx, message) {
  return { ...message, unread: !message.readBy || !message.readBy[ctx.user.id] };
}
route('GET', '/api/mailbox', 'any', ({ ctx, query }) => {
  const unreadOnly = query.get('unread') === '1';
  return mine(db.messages, ctx).filter(m => !m.archived && visibleMessage(ctx, m)).map(m => mailboxItem(ctx, m)).filter(m => !unreadOnly || m.unread).sort((a, b) => b.at - a.at);
});
route('POST', '/api/mailbox', 'boss', ({ ctx, b }) => {
  const message = text(b.message, 1200), subject = text(b.subject, 120); need(subject && message, 'Enter a subject and message');
  const target = ['all', 'manager', 'worker'].includes(b.target) ? b.target : '';
  const recipientId = text(b.recipientId, 60); const recipient = recipientId && mine(db.users, ctx).find(u => u.id === recipientId && u.active && u.role !== 'boss');
  need(recipient || target, 'Choose a staff member or send an announcement');
  const entry = { id: id(), shopId: ctx.shop.id, subject, message, target: recipient ? '' : target, recipientId: recipient?.id || '', recipientName: recipient?.name || '', at: Date.now(), by: ctx.user.name, byId: ctx.user.id, readBy: { [ctx.user.id]: Date.now() } };
  db.messages.push(entry); log(ctx, `Sent ${recipient ? `a direct message to ${recipient.name}` : `${target} announcement`}`); return mailboxItem(ctx, entry);
});
route('POST', '/api/mailbox/:id/read', 'any', ({ ctx, params }) => { const entry = mine(db.messages, ctx).find(m => m.id === params.id && !m.archived && visibleMessage(ctx, m)); need(entry, 'Message not found', 404); entry.readBy = entry.readBy || {}; entry.readBy[ctx.user.id] = Date.now(); return mailboxItem(ctx, entry); });
route('DELETE', '/api/mailbox/:id', 'boss', ({ ctx, params }) => { const entry = mine(db.messages, ctx).find(m => m.id === params.id && !m.archived); need(entry, 'Message not found', 404); entry.archived = true; log(ctx, 'Deleted a mailbox message'); return {}; });
route('POST', '/api/mailbox/to-boss', 'any', ({ ctx, b }) => {
  need(ctx.user.role !== 'boss', 'The boss can use the mailbox directly'); const subject = text(b.subject, 120), message = text(b.message, 1200); need(subject && message, 'Enter a subject and message');
  const owner = mine(db.users, ctx).find(u => u.role === 'boss'); need(owner, 'Business owner account not found', 404);
  const entry = { id: id(), shopId: ctx.shop.id, subject: `Staff request: ${subject}`, message, target: '', recipientId: owner.id, recipientName: owner.name, at: Date.now(), by: ctx.user.name, byId: ctx.user.id, readBy: { [ctx.user.id]: Date.now() } };
  db.messages.push(entry); log(ctx, `${ctx.user.name} sent a message to the boss`); return entry;
});
route('GET', '/api/ai/status', 'any', () => ({ configured: Boolean(process.env.NVIDIA_API_KEY), provider: 'NVIDIA NIM', model: process.env.NVIDIA_MODEL || 'nvidia/nemotron-3.5-bolt-e4b' }));
route('POST', '/api/ai/assistant', 'any', async ({ ctx, b }) => { const question = text(b.question, 1600); need(question, 'Ask Business Boss AI a question'); return businessAssistant(ctx, question, b.history); });
route('GET', '/api/ai/briefing', 'boss', ({ ctx }) => {
  const today = businessDay(ctx.shop); const sales = mine(db.txns, ctx).filter(t => t.type === 'sale' && t.status === 'completed' && t.day === today);
  const revenue = sales.reduce((n, t) => n + t.total, 0), tax = sales.reduce((n, t) => n + t.tax, 0), expenses = mine(db.expenses, ctx).filter(x => x.day === today).reduce((n, x) => n + x.amount, 0);
  const lowStock = mine(db.products, ctx).filter(p => !p.archived && p.stock !== null && p.stock <= (Number.isInteger(p.minStock) ? p.minStock : 5)).map(p => ({ name: p.name, stock: p.stock }));
  const overdue = mine(db.credits, ctx).filter(c => c.status === 'open' && c.due < today).map(c => ({ no: c.no, customer: c.customer, item: c.item, amount: c.amount, due: c.due }));
  return { day: today, revenue, tax, expenses, sales: sales.length, items: sales.reduce((n, t) => n + t.items.reduce((sum, i) => sum + i.qty, 0), 0), lowStock, overdue, health: storeHealthReport(ctx) };
});
route('GET', '/api/ai/store-health', 'boss', ({ ctx }) => storeHealthReport(ctx));
route('POST', '/api/ai/monitor', 'boss', ({ ctx }) => {
  const report = storeHealthReport(ctx); const fingerprint = report.findings.map(x => `${x.title}:${x.detail}`).join('|');
  if (fingerprint && ctx.shop.lastHealthAlert !== fingerprint) {
    ctx.shop.lastHealthAlert = fingerprint;
    db.messages.push({ id: id(), shopId: ctx.shop.id, subject: 'Business Boss AI: store health alert', message: report.findings.map(x => `${x.title}\n${x.detail}`).join('\n\n'), target: '', recipientId: ctx.user.id, recipientName: ctx.user.name, at: Date.now(), by: 'Business Boss AI', byId: '', readBy: {} });
    log(ctx, 'Business Boss AI sent a store health alert to the boss mailbox');
  }
  if (!fingerprint) ctx.shop.lastHealthAlert = '';
  return report;
});
route('GET', '/api/profit', 'boss', ({ ctx, query }) => {
  const from = /^\d{4}-\d\d-\d\d$/.test(query.get('from') || '') ? query.get('from') : businessDay(ctx.shop); const to = /^\d{4}-\d\d-\d\d$/.test(query.get('to') || '') ? query.get('to') : from; need(from <= to, 'Start date must be before end date');
  const sales = mine(db.txns, ctx).filter(t => t.type === 'sale' && t.status === 'completed' && t.day >= from && t.day <= to);
  const lines = sales.flatMap(t => t.items.map(item => ({ item, product: mine(db.products, ctx).find(p => p.id === item.productId) })));
  const grossSales = sales.reduce((n, t) => n + t.total, 0), tax = sales.reduce((n, t) => n + t.tax, 0);
  const netSales = sales.reduce((n, t) => n + Math.max(0, (Number.isInteger(t.subtotal) ? t.subtotal : t.total) - (t.discount || 0)), 0);
  const costed = lines.filter(x => Number.isInteger(x.item.costPrice) ? x.item.costPrice > 0 : x.product && Number.isInteger(x.product.costPrice) && x.product.costPrice > 0);
  const costs = costed.reduce((n, x) => n + (Number.isInteger(x.item.costPrice) ? x.item.costPrice : x.product.costPrice) * x.item.qty, 0);
  const missing = lines.filter(x => !costed.includes(x)); const missingCostLines = missing.length; const expenses = mine(db.expenses, ctx).filter(x => x.day >= from && x.day <= to).reduce((n, x) => n + x.amount, 0);
  const missingProducts = [...new Set(missing.map(x => x.item.name))].slice(0, 30);
  return { from, to, grossSales, tax, netSales, costs, expenses, grossProfit: netSales - costs, netProfit: netSales - costs - expenses, costedLines: costed.length, missingCostLines, missingProducts, itemCount: lines.length, complete: missingCostLines === 0 };
});

/* selling */
route('POST', '/api/txns', 'any', ({ ctx, b }) => {
  need(['sale', 'invoice', 'process', 'check'].includes(b.type), 'Unknown action');
  const requestId = text(b.requestId, 60);
  // A repeated tap or a retry on bad internet must not record the same sale twice.
  const dup = requestId && mine(db.txns, ctx).find(t => t.requestId === requestId && t.byId === ctx.user.id);
  if (dup) return dup;
  const items = buildItems(ctx, b.items, b.type);
  const sums = totals(ctx, items, ['sale', 'invoice'].includes(b.type) ? b.discount : 0);
  const photo = savePhoto(ctx.shop.id, b.photoData);
  const overrides = items.filter(i => i.priceOverridden);
  if (overrides.length) log(ctx, `Used authorized custom price${overrides.length > 1 ? 's' : ''} on ${overrides.map(i => '"' + i.name + '"').join(', ')}`);
  const customItems = items.filter(i => i.customItem);
  if (customItems.length) log(ctx, `Added custom item${customItems.length > 1 ? 's' : ''} to ${b.type}: ${customItems.map(i => '"' + i.name + '"').join(', ')}`);
  const customer = customerForTransaction(ctx, b);
  if (b.type === 'sale') takeStock(ctx, items, 'Sale completed');
  return addTxn(ctx, b.type, {
    requestId, items, ...sums, photo, customerId: customer?.id || '', customer: customer?.name || '', customerContact: customer ? (customer.phone || customer.email) : '',
    note: text(b.note, 200), payment: b.type === 'sale' ? text(b.payment, 30) || 'Cash' : '',
    due: /^\d{4}-\d\d-\d\d$/.test(b.due || '') ? b.due : ''
  });
});
// Unfinished work only. This is not the sales history.
route('GET', '/api/open', 'any', ({ ctx }) => mine(db.txns, ctx)
  .filter(t => (t.type === 'process' && t.status === 'open') || (t.type === 'invoice' && t.status === 'unpaid')).reverse());
route('GET', '/api/documents', 'any', ({ ctx, query }) => {
  const type = text(query.get('type'), 20);
  need(['sale', 'invoice'].includes(type), 'Unknown document type');
  const isWorker = ctx.user.role === 'worker';
  return mine(db.txns, ctx).filter(t => t.type === type && (!isWorker || t.byId === ctx.user.id)).sort((a, b) => b.at - a.at).slice(0, 200);
});
const openTxn = (ctx, tid) => {
  const t = mine(db.txns, ctx).find(x => x.id === tid && ['open', 'unpaid'].includes(x.status));
  need(t, 'This order was already finished or cancelled', 404);
  return t;
};
route('POST', '/api/open/:id/complete', 'any', ({ ctx, b, params }) => {
  const t = openTxn(ctx, params.id);
  takeStock(ctx, t.items, `Completed ${t.no}`, t.no);
  t.status = t.type === 'invoice' ? 'paid' : 'completed';
  const { items, subtotal, discount, tax, taxRate, total, customer, customerContact, note, photo } = t;
  return addTxn(ctx, 'sale', { items, subtotal, discount, tax, taxRate, total, customerId: t.customerId || '', customer, customerContact, note, photo, payment: text(b.payment, 30) || 'Cash', from: t.no });
});
route('POST', '/api/open/:id/cancel', 'lead', ({ ctx, params }) => {
  const t = openTxn(ctx, params.id);
  t.status = 'cancelled'; log(ctx, `Cancelled ${t.no}`);
  return {};
});

/* boss only: records */
route('POST', '/api/unlock', 'boss', ({ ctx, b }) => {
  const key = 'unlock|' + ctx.user.id; guard(key);
  if (!verify(b.password, ctx.user.pass)) { strike(key); throw new Fail('Wrong password'); }
  tries.delete(key);
  ctx.session.unlockedUntil = Date.now() + 10 * 60e3;
  return {};
});
route('POST', '/api/lock', 'boss', ({ ctx }) => { ctx.session.unlockedUntil = 0; return {}; });
route('GET', '/api/records', 'records', ({ ctx, query }) => {
  const day = v => (/^\d{4}-\d\d-\d\d$/.test(v || '') ? v : businessDay(ctx.shop));
  return report(ctx, day(query.get('from')), day(query.get('to')));
});
route('POST', '/api/records/reviewed', 'records', ({ ctx, b }) => {
  const due = pendingDays(ctx.shop);
  (Array.isArray(b.days) ? b.days : []).forEach(d => { if (due.includes(d)) ctx.shop.reviewed.push(d); });
  return {};
});
route('POST', '/api/records/:id/void', 'records', ({ ctx, b, params }) => {
  const t = mine(db.txns, ctx).find(x => x.id === params.id && x.type === 'sale' && x.status === 'completed');
  need(t, 'Sale not found', 404);
  need(text(b.reason), 'Give a reason');
  t.status = 'voided'; t.voidReason = text(b.reason, 200);
  t.items.forEach(i => { const p = mine(db.products, ctx).find(x => x.id === i.productId); if (p && p.stock !== null) { p.stock += i.qty; movement(ctx, p, i.qty, `Stock returned after void ${t.no}`, t.no); } });
  const source = t.from && mine(db.txns, ctx).find(x => x.no === t.from);
  if (source) source.status = 'cancelled';
  log(ctx, `Voided ${t.no}: ${t.voidReason}`);
  return {};
});
/* growth operations: purchasing, returns, delivery, approvals and loyalty */
route('GET', '/api/purchase-orders', 'lead', ({ ctx }) => mine(db.purchaseOrders, ctx).slice().reverse());
route('POST', '/api/purchase-orders', 'lead', ({ ctx, b }) => { const supplier = text(b.supplier, 100), items = Array.isArray(b.items) ? b.items : []; need(supplier && items.length, 'Supplier and at least one item are required'); const rows = items.map(x => { const p = mine(db.products, ctx).find(p => p.id === text(x.productId, 60) && !p.archived); const qty = Number(x.qty); need(p && Number.isInteger(qty) && qty > 0, 'Choose valid products and quantities'); return { productId: p.id, product: p.name, qty, received: 0, cost: x.cost === '' ? null : money(x.cost, 'Item cost') }; }); const po = { id: id(), shopId: ctx.shop.id, no: `PO-${String((ctx.shop.counters.purchaseOrder = (ctx.shop.counters.purchaseOrder || 0) + 1)).padStart(5, '0')}`, supplier, items: rows, status: 'ordered', note: text(b.note, 300), at: Date.now(), by: ctx.user.name }; db.purchaseOrders.push(po); log(ctx, `Created purchase order ${po.no}`); return po; });
route('POST', '/api/purchase-orders/:id/receive', 'lead', ({ ctx, params, b }) => { const po = mine(db.purchaseOrders, ctx).find(x => x.id === params.id); need(po && po.status !== 'received', 'Purchase order not found or already received', 404); po.items.forEach(i => { const qty = Number((b.received || {})[i.productId] || 0); need(Number.isInteger(qty) && qty >= 0 && qty <= i.qty - i.received, 'Received quantity is invalid'); if (qty) { const p = mine(db.products, ctx).find(x => x.id === i.productId); if (p && p.stock !== null) { p.stock += qty; movement(ctx, p, qty, `Purchase order ${po.no}`, po.no); } if (p && i.cost !== null) p.costPrice = i.cost; i.received += qty; } }); po.status = po.items.every(i => i.received >= i.qty) ? 'received' : 'part-received'; po.receivedAt = Date.now(); log(ctx, `Received stock for ${po.no}`); return po; });
route('GET', '/api/returns', 'lead', ({ ctx }) => mine(db.returns, ctx).slice().reverse());
route('POST', '/api/returns', 'lead', ({ ctx, b }) => { const sale = mine(db.txns, ctx).find(t => t.id === text(b.saleId, 60) && t.type === 'sale' && t.status === 'completed'); need(sale, 'Choose a completed sale'); const items = Array.isArray(b.items) ? b.items : []; need(items.length, 'Choose at least one item'); const earlier = mine(db.returns, ctx).filter(x => x.saleId === sale.id); const returned = items.map(x => { const line = sale.items.find(i => i.productId === text(x.productId, 60)); const qty = Number(x.qty); const alreadyReturned = earlier.reduce((n, entry) => n + (entry.items || []).filter(i => i.productId === (line && line.productId)).reduce((sum, i) => sum + i.qty, 0), 0); need(line && Number.isInteger(qty) && qty > 0 && qty <= line.qty - alreadyReturned, 'Return quantity exceeds the quantity sold'); const p = mine(db.products, ctx).find(p => p.id === line.productId); if (p && p.stock !== null) { p.stock += qty; movement(ctx, p, qty, `Return from ${sale.no}`, sale.no); } return { productId: line.productId, product: line.name, qty, refund: line.price * qty }; }); const entry = { id: id(), shopId: ctx.shop.id, no: `RET-${String((ctx.shop.counters.return = (ctx.shop.counters.return || 0) + 1)).padStart(5, '0')}`, saleNo: sale.no, saleId: sale.id, items: returned, reason: text(b.reason, 300), at: Date.now(), by: ctx.user.name }; db.returns.push(entry); log(ctx, `Recorded return ${entry.no} from ${sale.no}`); return entry; });
route('GET', '/api/deliveries', 'any', ({ ctx }) => mine(db.deliveries, ctx).filter(x => ctx.user.role !== 'worker' || x.byId === ctx.user.id).slice().reverse());
route('POST', '/api/deliveries', 'lead', ({ ctx, b }) => { const customer = text(b.customer, 80), phone = text(b.phone, 40), address = text(b.address, 240), item = text(b.item, 160); need(customer && phone && address && item, 'Customer, phone, address and item are required'); const entry = { id: id(), shopId: ctx.shop.id, no: `DLV-${String((ctx.shop.counters.delivery = (ctx.shop.counters.delivery || 0) + 1)).padStart(5, '0')}`, customer, phone, address, item, fee: money(b.fee || 0, 'Delivery fee'), status: 'new', note: text(b.note, 300), at: Date.now(), by: ctx.user.name, byId: ctx.user.id }; db.deliveries.push(entry); log(ctx, `Created delivery ${entry.no}`); return entry; });
route('POST', '/api/deliveries/:id/status', 'lead', ({ ctx, params, b }) => { const entry = mine(db.deliveries, ctx).find(x => x.id === params.id); need(entry, 'Delivery not found', 404); need(['new', 'out-for-delivery', 'delivered', 'cancelled'].includes(b.status), 'Invalid delivery status'); entry.status = b.status; entry.updatedAt = Date.now(); entry.updatedBy = ctx.user.name; log(ctx, `Updated ${entry.no} to ${entry.status}`); return entry; });
route('GET', '/api/approvals', 'any', ({ ctx }) => mine(db.approvals, ctx).filter(x => ctx.user.role === 'boss' || x.byId === ctx.user.id).slice().reverse());
route('POST', '/api/approvals', 'lead', ({ ctx, b }) => { const type = text(b.type, 60), reason = text(b.reason, 400); need(type && reason, 'Approval type and reason are required'); const entry = { id: id(), shopId: ctx.shop.id, type, reason, amount: b.amount === '' || b.amount === undefined ? null : money(b.amount, 'Amount'), status: 'pending', at: Date.now(), by: ctx.user.name, byId: ctx.user.id }; db.approvals.push(entry); log(ctx, `Requested boss approval: ${type}`); return entry; });
route('POST', '/api/approvals/:id/decide', 'boss', ({ ctx, params, b }) => { const entry = mine(db.approvals, ctx).find(x => x.id === params.id && x.status === 'pending'); need(entry, 'Pending approval not found', 404); need(['approved', 'declined'].includes(b.status), 'Choose approve or decline'); entry.status = b.status; entry.decisionNote = text(b.note, 300); entry.decidedAt = Date.now(); entry.decidedBy = ctx.user.name; log(ctx, `${b.status} approval ${entry.type}`); return entry; });
route('GET', '/api/customers/:id/statement', 'lead', ({ ctx, params }) => { const customer = mine(db.customers, ctx).find(x => x.id === params.id && !x.archived); need(customer, 'Customer not found', 404); const sales = mine(db.txns, ctx).filter(t => t.type === 'sale' && t.status === 'completed' && t.customerId === customer.id); const credits = mine(db.credits, ctx).filter(c => c.customer.toLowerCase() === customer.name.toLowerCase()); return { customer, sales, credits, totalSales: sales.reduce((n, x) => n + x.total, 0), outstanding: credits.filter(c => c.status === 'open').reduce((n, x) => n + Math.max(0, x.amount - (x.paidAmount || 0)), 0) }; });
route('POST', '/api/customers/:id/loyalty', 'lead', ({ ctx, params, b }) => { const customer = mine(db.customers, ctx).find(x => x.id === params.id && !x.archived); need(customer, 'Customer not found', 404); const points = Number(b.points); need(Number.isInteger(points) && points !== 0 && Math.abs(points) <= 100000, 'Points must be a whole number'); customer.loyaltyPoints = Math.max(0, (customer.loyaltyPoints || 0) + points); log(ctx, `Changed loyalty points for ${customer.name} by ${points}`); return { loyaltyPoints: customer.loyaltyPoints }; });
route('GET', '/api/business-alerts', 'any', ({ ctx }) => ({ lowStock: mine(db.products, ctx).filter(p => !p.archived && p.stock !== null && p.stock <= (Number.isInteger(p.minStock) ? p.minStock : 5)).map(p => ({ name: p.name, stock: p.stock })), openApprovals: mine(db.approvals, ctx).filter(a => a.status === 'pending').length, missingClockOut: mine(db.attendance, ctx).filter(a => !a.clockOut && a.day < businessDay(ctx.shop)).map(a => a.user) }));
route('GET', '/api/staff-performance', 'boss', ({ ctx }) => mine(db.users, ctx).filter(u => u.role !== 'boss').map(u => { const sales = mine(db.txns, ctx).filter(t => t.type === 'sale' && t.status === 'completed' && t.byId === u.id); const attendance = mine(db.attendance, ctx).filter(a => a.userId === u.id); return { name: u.name, role: u.role, sales: sales.length, total: sales.reduce((n, t) => n + t.total, 0), shifts: attendance.length, openShifts: attendance.filter(a => !a.clockOut).length }; }));
const backupCollections = ['products', 'txns', 'log', 'customers', 'inventory', 'agreements', 'credits', 'expenses', 'suppliers', 'cashCounts', 'attendance', 'losses', 'notices', 'messages', 'purchaseOrders', 'returns', 'deliveries', 'approvals'];
route('GET', '/api/backup', 'records', ({ ctx }) => {
  const out = { format: 'mat-records-backup-v1', exportedAt: new Date().toISOString(), shop: publicShop(ctx.shop), users: mine(db.users, ctx).map(publicUser) };
  backupCollections.forEach(key => out[key] = mine(db[key], ctx));
  return out;
});
route('POST', '/api/backup/restore', 'records', ({ ctx, b }) => {
  need(text(b.confirm, 40) === ctx.shop.code, 'Enter the exact shop registration code to restore a backup');
  const source = b.backup;
  need(source && source.format === 'mat-records-backup-v1' && source.shop && typeof source.shop === 'object', 'Choose a valid MAT Records backup file');
  need(source.shop.code === ctx.shop.code, 'This backup belongs to a different shop');
  backupCollections.forEach(key => {
    if (source[key] === undefined) return;
    need(Array.isArray(source[key]), `Backup ${key} data is invalid`);
  });
  backupCollections.forEach(key => {
    if (Array.isArray(source[key])) db[key] = db[key].filter(x => x.shopId !== ctx.shop.id).concat(source[key].filter(x => x && typeof x === 'object').map(x => ({ ...x, shopId: ctx.shop.id })));
  });
  log(ctx, `Restored business data from backup exported ${text(source.exportedAt, 80) || 'at an unknown time'}`);
  return { restored: true };
});

/* boss only: staff and settings */
route('GET', '/api/staff', 'boss', ({ ctx }) => mine(db.users, ctx).filter(u => u.role !== 'boss').map(publicUser));
route('POST', '/api/staff', 'boss', ({ ctx, b }) => {
  const username = text(b.username, 40).toLowerCase();
  need(/^[a-z0-9._-]{3,40}$/.test(username), 'Username: 3 or more letters or numbers, no spaces');
  need(!mine(db.users, ctx).some(u => u.username === username), 'That username is taken');
  need(['manager', 'worker'].includes(b.role), 'Choose manager or worker');
  need(text(b.name), 'Name is required');
  checkPassword(b.password);
  const u = { id: id(), shopId: ctx.shop.id, role: b.role, name: text(b.name, 60), username, pass: hash(b.password), pin: b.role === 'manager' ? hash(checkPin(b.pin)) : null, active: true };
  db.users.push(u); log(ctx, `Signed up ${u.role} ${u.name}`);
  return publicUser(u);
});
route('PUT', '/api/staff/:id', 'boss', ({ ctx, b, params }) => {
  const u = mine(db.users, ctx).find(x => x.id === params.id && x.role !== 'boss');
  need(u, 'Staff member not found', 404);
  if (b.password) checkPassword(b.password);
  if (b.pin) { need(u.role === 'manager', 'Only managers have a PIN'); checkPin(b.pin); }
  if (b.password) { u.pass = hash(b.password); for (const k of [...tries.keys()]) if (k.endsWith('|' + u.id)) tries.delete(k); }
  if (b.pin) u.pin = hash(b.pin);
  if (typeof b.active === 'boolean') u.active = b.active;
  endSessions(u.id);
  log(ctx, `Updated account of ${u.name}${typeof b.active === 'boolean' ? (b.active ? ' (turned on)' : ' (turned off)') : ' (new sign-in details)'}`);
  return publicUser(u);
});
route('DELETE', '/api/staff/:id', 'boss', ({ ctx, params }) => {
  const index = db.users.findIndex(u => u.shopId === ctx.shop.id && u.id === params.id && u.role !== 'boss');
  need(index >= 0, 'Staff member not found', 404);
  const [u] = db.users.splice(index, 1);
  endSessions(u.id);
  for (const k of [...tries.keys()]) if (k.endsWith('|' + u.id)) tries.delete(k);
  // Transaction and audit rows retain the staff name recorded at the time,
  // while this removes the account and all current access immediately.
  log(ctx, `Deleted staff account for ${u.name}`);
  return {};
});
route('PUT', '/api/settings', 'boss', ({ ctx, b }) => {
  Object.assign(ctx.shop, shopSettings(b), {
    managerCanAdd: !!b.managerCanAdd, managerCanPrice: !!b.managerCanPrice, managerCanDiscount: !!b.managerCanDiscount
  });
  log(ctx, 'Changed shop settings');
  return {};
});
route('POST', '/api/store-lock', 'boss', ({ ctx, b }) => {
  need(typeof b.locked === 'boolean', 'Choose whether to lock or open the store');
  ctx.shop.locked = b.locked;
  log(ctx, b.locked ? 'Locked the store for all managers and workers' : 'Opened the store for all managers and workers');
  return { locked: ctx.shop.locked };
});

/* ---------- HTTP ---------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 3e6) { reject(new Fail('Upload is too large', 413)); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      try { const v = JSON.parse(Buffer.concat(chunks).toString() || '{}'); resolve(v && typeof v === 'object' ? v : {}); }
      catch { reject(new Fail('Bad request')); }
    });
  });
}
function authenticate(req) {
  const m = /(?:^|;\s*)mat=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  if (!m) return null;
  const key = sha(m[1]); const session = db.sessions[key];
  if (!session || session.expires < Date.now()) return null;
  const user = db.users.find(u => u.id === session.userId && u.active);
  return user && { key, session, user, shop: db.shops.find(s => s.id === user.shopId) };
}

const handler = async (req, res) => {
  const started = Date.now();
  const requestId = crypto.randomBytes(6).toString('hex');
  res.setHeader('X-Request-ID', requestId);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), geolocation=(), microphone=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; media-src 'self' blob:");
  res.on('finish', () => {
    // Structured operational logging, without cookies, passwords, tokens, or request bodies.
    console.log(JSON.stringify({ at: new Date().toISOString(), level: 'info', requestId, method: req.method, path: req.url.split('?')[0], status: res.statusCode, durationMs: Date.now() - started }));
  });
  try {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'GET' && url.pathname === '/health') {
      return send(res, 200, { ok: true, service: 'mat-records', time: new Date().toISOString(), persistence: firestoreEnabled ? 'firestore' : (SERVERLESS ? 'not-configured' : 'local-disk') });
    }
    await storageReady;
    if (url.pathname.startsWith('/photos/')) {
      const ctx = authenticate(req); const name = path.basename(url.pathname);
      const file = path.join(PHOTOS, name);
      if (!ctx || !name.startsWith(ctx.shop.id + '-') || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=3600' });
      return fs.createReadStream(file).pipe(res);
    }
    if (url.pathname.startsWith('/api/')) {
      // A Vercel instance can stay warm after another phone or another
      // instance changes Firestore. Reload before every business request so a
      // newly-created worker, product, sale, or setting is visible everywhere
      // instead of using that instance's old in-memory snapshot.
      if (firestoreEnabled) await firestoreLoad();
      // A serverless instance has no durable local disk. Refuse account and
      // business-data requests until Firestore is configured instead of
      // creating an account that disappears before the next request.
      if (SERVERLESS && !firestoreEnabled) {
        const required = missingFirebaseVariables.length ? missingFirebaseVariables : ['FIREBASE_SERVICE_ACCOUNT_JSON'];
        const error = new Fail(`Online storage is not configured. In Vercel Production add a Firebase service account, then redeploy this project.`, 503, 'persistence_setup');
        error.details = { missing: required };
        throw error;
      }
      const parts = url.pathname.split('/'); const params = {};
      const r = routes.find(r => r.method === req.method && r.parts.length === parts.length &&
        r.parts.every((p, i) => p.startsWith(':') ? (params[p.slice(1)] = parts[i], true) : p === parts[i]));
      need(r, 'Not found', 404);
      // Requiring JSON blocks other websites from submitting forms to this one.
      if (req.method !== 'GET') need((req.headers['content-type'] || '').startsWith('application/json'), 'Bad request', 415);
      const b = req.method === 'GET' ? {} : await readBody(req);
      let ctx = null;
      if (r.access !== 'public') {
        ctx = authenticate(req);
        need(ctx, 'Please sign in', 401, 'signin');
        if (r.access === 'lead') need(ctx.user.role !== 'worker', 'Not allowed for workers', 403);
        if (r.access === 'boss' || r.access === 'records') need(ctx.user.role === 'boss', 'Only the boss can do this', 403);
        if (r.access === 'records') need(ctx.session.unlockedUntil > Date.now(), 'Enter your password to open the records', 423, 'locked');
        // Staff retain the ability to sign in and see the locked notice, but
        // cannot create, edit, sell, or otherwise change business data.
        if (ctx.shop.locked && ctx.user.role !== 'boss' && req.method !== 'GET' && url.pathname !== '/api/logout') {
          throw new Fail('The boss has locked this store. You are signed in, but actions are disabled until it is opened.', 423, 'store_locked');
        }
      }
      const out = await r.fn({ ctx, b, res, req, params, query: url.searchParams });
      const persisted = out && out._persisted === true;
      if (persisted) delete out._persisted;
      if (req.method !== 'GET' && !persisted) await save();
      return send(res, 200, out);
    }
    let rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const file = path.join(PUB, path.normalize(rel));
    if (!file.startsWith(PUB + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (!(e instanceof Fail)) console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e instanceof Fail ? e.message : 'Something went wrong on the server', code: e.code, details: e.details });
  }
};
const server = http.createServer(handler);
if (require.main === module) server.listen(PORT, () => console.log(`MAT Records is running: open http://localhost:${PORT}`));
module.exports = handler;
