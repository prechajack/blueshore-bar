import { createClient } from '@supabase/supabase-js';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';

export const MENU = JSON.parse(readFileSync(new URL('./menu.json', import.meta.url), 'utf8'));
export const BY = Object.fromEntries(MENU.M.map(m => [m.id, m]));
export const TABLES = MENU.ZONES.flatMap(([p, n, c]) => Array.from({ length: c }, (_, i) => p + (i + 1)));
export const ROOMS = new Map((MENU.ROOMS || []).map(([id, name]) => [id, name]));
export const SEATS = [...TABLES, ...ROOMS.keys()];
export const isRoom = s => ROOMS.has(String(s || ''));
export const DEFAULT_ZONES = MENU.ZONES.filter(z => z[0] !== 'L');
export const seatsOf = zones => [...zones.flatMap(([p, n, c]) => Array.from({ length: c }, (_, i) => p + (i + 1))), ...ROOMS.keys()];

const env = k => process.env[k] || '';
export const db = globalThis.__MOCKDB || createClient(env('SUPABASE_URL') || 'http://localhost:54321', env('SUPABASE_SERVICE_KEY') || 'missing', { auth: { persistSession: false } });

// ---------- settings ----------
export async function getSetting(key, def) {
  const { data } = await db.from('settings').select('value').eq('key', key).maybeSingle();
  return data ? data.value : def;
}
export async function setSetting(key, value) {
  const { error } = await db.from('settings').upsert({ key, value });
  if (error) throw error;
}
export async function getZones() {
  const z = await getSetting('zones', null);
  // one-time change asked for by the owner (29 Dec 2026): S = 12 tables around the bar, D = 3 dinner tables
  if (Array.isArray(z) && z.some(x => x[0] === 'S' && x[1] === 'เตียงอาบแดด' && x[2] === 8)) {
    for (const x of z) { if (x[0] === 'S') { x[1] = 'โต๊ะรอบบาร์'; x[2] = 12; } if (x[0] === 'D' && x[2] === 6) x[2] = 3; }
    await setSetting('zones', z);
  }
  return Array.isArray(z) && z.length ? z : DEFAULT_ZONES;
}
export const defaultStock = () => Object.fromEntries(Object.entries(MENU.ING).map(([k, v]) => [k, v[2]]));
export async function getStock() {
  const s = await getSetting('stock', null);
  if (s) { for (const k in MENU.ING) if (s[k] == null) s[k] = MENU.ING[k][2]; return s; }
  const d = defaultStock(); await setSetting('stock', d); return d;
}
export const getMarkup = () => getSetting('markup', 30);
export const getKitDisc = () => getSetting('kitdisc', 10); // % the partner kitchen takes off its own list price
export const getFresh = () => getSetting('fresh', { squid: true, fish: true });

// ---------- prices ----------
export const sell = (m, mk) => m.dest === 'bar' || m.fixed ? m.price : Math.ceil(m.price * (1 + mk / 100) / 10) * 10;
// dest: bar = drinks, own = sashimi we make ourselves, kitchen = partner kitchen (only this one is owed money)
export const cost = (m, disc = 0) => m.dest === 'kitchen' ? Math.round(m.price * (1 - disc / 100)) : 0;
export function finance(items) {
  const f = { total: 0, food: 0, list: 0, disc: 0, pay: 0, foodProfit: 0, own: 0, drinks: 0, profit: 0 };
  for (const i of items) {
    const m = BY[i.id], amt = i.price * i.qty; f.total += amt;
    if (m?.dest === 'kitchen') { const pay = (i.cost ?? m.price) * i.qty, list = (i.list ?? m.price) * i.qty; f.food += amt; f.list += list; f.pay += pay; f.disc += list - pay; }
    else if (m?.dest === 'own') f.own += amt; else f.drinks += amt;
  }
  f.foodProfit = f.food - f.pay; f.profit = f.total - f.pay;
  return f;
}
export function available(m, stock, fresh, qty = 1) {
  if (m.src) return m.src === 'both' ? fresh.squid && fresh.fish : !!fresh[m.src];
  if (!m.rec) return true;
  return Object.entries(m.rec).every(([k, q]) => (stock[k] ?? 0) >= q * qty);
}

// ---------- auth (phone + PIN, signed cookie) ----------
let _sec = null;
export async function secrets() {
  if (_sec) return _sec;
  let s = await getSetting('secrets', null);
  if (!s) { s = { session: crypto.randomBytes(32).toString('hex'), printer: crypto.randomBytes(9).toString('base64url') }; await setSetting('secrets', s); }
  if (env('SESSION_SECRET')) s.session = env('SESSION_SECRET');
  if (env('PRINTER_KEY')) s.printer = env('PRINTER_KEY');
  return (_sec = s);
}
export const hashPin = (phone, pin, sec) => crypto.createHash('sha256').update(`${phone}:${pin}:${sec}`).digest('hex');
const sign = (s, sec) => crypto.createHmac('sha256', sec).update(s).digest('base64url');
export function makeCookie(u, sec) {
  const body = Buffer.from(JSON.stringify({ p: u.phone, r: u.role, n: u.name, e: Date.now() + 1000 * 60 * 60 * 24 * 14 })).toString('base64url');
  return `bs=${body}.${sign(body, sec)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${60 * 60 * 24 * 14}`;
}
export function readSession(req, sec) {
  const c = (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('bs='));
  if (!c) return null;
  const [body, sig] = c.slice(3).split('.');
  if (!body || !sig) return null;
  const a = Buffer.from(sign(body, sec)), b = Buffer.from(sig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try { const s = JSON.parse(Buffer.from(body, 'base64url').toString()); return s.e > Date.now() ? s : null; } catch { return null; }
}

// ---------- LINE Messaging API ----------
// ownerOnly: send just to targets the owner marked as allowed to see sales and profit
export async function lineNotify(text, ownerOnly = false) {
  const token = env('LINE_CHANNEL_TOKEN');
  if (!token) return;
  const { data } = await db.from('line_targets').select('user_id').eq('enabled', true);
  const boss = ownerOnly ? new Set(await getSetting('profit_targets', [])) : null;
  await Promise.all((data || []).filter(t => !boss || boss.has(t.user_id)).map(t => fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ to: t.user_id, messages: [{ type: 'text', text: text.slice(0, 4900) }] })
  }).catch(() => null)));
}
export async function lineReply(replyToken, text) {
  const token = env('LINE_CHANNEL_TOKEN');
  if (!token || !replyToken) return;
  await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ replyToken, messages: [{ type: 'text', text }] })
  }).catch(() => null);
}
export function lineSignatureOk(raw, sig) {
  const secret = env('LINE_CHANNEL_SECRET');
  if (!secret || !sig) return false;
  const h = crypto.createHmac('sha256', secret).update(raw).digest('base64');
  return h.length === sig.length && crypto.timingSafeEqual(Buffer.from(h), Buffer.from(sig));
}

// ---------- time (Bangkok) ----------
export function bkkDayStart(d = new Date()) {
  const t = new Date(d.getTime() + 7 * 3600e3); t.setUTCHours(0, 0, 0, 0);
  return new Date(t.getTime() - 7 * 3600e3);
}
export const baht = n => '฿' + Math.round(n).toLocaleString('en-US');

export const itemsText = items => items.map(i => `${i.qty} x ${BY[i.id]?.name || i.id}`).join('\n');
