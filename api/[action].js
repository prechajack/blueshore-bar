import crypto from 'node:crypto';
import {
  MENU, BY, SEATS, db, getSetting, setSetting, getStock, getMarkup, getFresh, defaultStock,
  sell, cost, finance, getKitDisc, available, secrets, ROOMS, isRoom, TABLES, hashPin, makeCookie, getZones, seatsOf, readSession, lineNotify, lineReply, lineSignatureOk,
  bkkDayStart, baht, itemsText
} from '../lib/core.js';

import { readFileSync } from 'node:fs';
const TANYA_HOUSES = JSON.parse(readFileSync(new URL('../lib/tanya-houses.json', import.meta.url), 'utf8'));
const TANYA_ACTS = JSON.parse(readFileSync(new URL('../lib/tanya-acts.json', import.meta.url), 'utf8'));
const env = k => process.env[k] || '';
const readRaw = req => new Promise((res, rej) => { let d = ''; req.on('data', c => d += c); req.on('end', () => res(d)); req.on('error', rej); });
const send = (res, code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(obj)); };
const fail = (res, code, msg) => send(res, code, { error: msg });
const isSeat = async s => seatsOf(await getZones()).includes(String(s || ''));


// ---------- Blue Shore trip helpers ----------
const TRIP_SLOTS = { morning: 'รอบเช้า 08:00–13:00', sunset: 'รอบบ่าย 13:30–18:30' };
const todayBkk = () => new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
const newId = () => Date.now().toString(36) + crypto.randomBytes(5).toString('hex');
function tripFrom(b) {
  const S = (v, n) => String(v ?? '').replace(/[\u0000-\u0009\u000B-\u001F]/g, '').trim().slice(0, n);
  const date = S(b.date, 10), slot = S(b.slot, 10), guests = Math.round(Number(b.guests));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < todayBkk()) return { error: 'เลือกวันที่ให้ถูกต้อง' };
  if (!TRIP_SLOTS[slot]) return { error: 'เลือกรอบ' };
  if (!(guests >= 1 && guests <= 12)) return { error: 'จำนวน 1–12 ท่าน' };
  const name = S(b.name, 60), phone = S(b.phone, 20).replace(/[^\d+]/g, '');
  if (!name || phone.length < 9) return { error: 'กรอกชื่อและเบอร์โทรลูกค้า' };
  const total = 8900 + Math.max(0, guests - 8) * 899;
  const st = b.stay && typeof b.stay === 'object' ? b.stay : null;
  return { date, slot, guests, total, name, phone, lineId: S(b.lineId, 40), note: S(b.note, 300),
    stay: st ? { room: S(st.room, 80), name: S(st.name, 60), checkin: S(st.checkin, 10), checkout: S(st.checkout, 10) } : null };
}
const commFor = (p, guests) => p ? (p.rate || 0) + 100 * Math.max(0, (guests || 0) - 8) : 0;
async function slotBusy(trips, date, slot, exceptId) {
  if (trips.some(t => t.status === 'confirmed' && t.date === date && t.slot === slot && t.id !== exceptId)) return true;
  const blocks = await getSetting('bs_blocks', {});
  return !!blocks[date + '|' + slot];
}
async function saveTrips(list) {
  const cut = new Date(Date.now() - 400 * 864e5).toISOString().slice(0, 10);
  list = list.filter(t => t.date >= cut || !t.paid);
  if (list.length > 3000) list = list.slice(-3000);
  await setSetting('bs_trips', list);
}


// ---------- Blue Shore LINE OA (@770nmsyh) ----------
const VGROUP = () => (env('BLUESHORE_LINE_GROUP') || env('VELA_LINE_GROUP')) || 'C765a85e6835dbd5785e18c85e099cada';
const vOwnerOnly = () => (env('BLUESHORE_LINE_TO') || env('VELA_LINE_TO')).split(',').map(x => x.trim()).filter(x => x.startsWith('U'));
const vTeam = () => [VGROUP()];
const vOwners = () => [...new Set([...(env('BLUESHORE_LINE_TO') || env('VELA_LINE_TO')).split(','), VGROUP()].map(x => x.trim()).filter(Boolean))];
async function vCall(path, body) {
  const token = (env('BLUESHORE_LINE_TOKEN') || env('VELA_LINE_TOKEN')); if (!token) return;
  await fetch('https://api.line.me/v2/bot/message/' + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) }).catch(() => null);
}
const vReply = (replyToken, text, quick) => replyToken && vCall('reply', { replyToken, messages: [{ type: 'text', text: text.slice(0, 4900), ...(quick && quick.length ? { quickReply: { items: quick.slice(0, 13) } } : {}) }] });
const qrPost = (label, data, displayText) => ({ type: 'action', action: { type: 'postback', label: label.slice(0, 20), data, displayText } });
const qrPick = label => { const t = todayBkk(); const max = new Date(Date.parse(t) + 365 * 864e5).toISOString().slice(0, 10); return { type: 'action', action: { type: 'datetimepicker', label: label.slice(0, 20), data: 'pick', mode: 'date', initial: t, min: t, max } }; };
async function vPush(to, text) { for (const x of to) await vCall('push', { to: x, messages: [{ type: 'text', text: text.slice(0, 4900) }] }); }
const thShort = d => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString('th-TH', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }); };
function parseThDate(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/(\d{1,2})\s*[\/.-]\s*(\d{1,2})(?:\s*[\/.-]\s*(\d{2,4}))?/);
  if (!m) return '';
  let y = m[3] ? Number(m[3]) : 0; if (y && y < 100) y += 2000; if (y > 2400) y -= 543;
  const t = todayBkk(), mm = m[2].padStart(2, '0'), dd = m[1].padStart(2, '0');
  if (!y) { y = Number(t.slice(0, 4)); if (`${y}-${mm}-${dd}` < t) y++; }
  return `${y}-${mm}-${dd}`;
}
async function announceClosed(trip, exceptUid) {
  const partners = await getSetting('bs_partners', []);
  const to = [...new Set(partners.filter(p => p.active).flatMap(p => p.line || []))].filter(u => u !== exceptUid);
  if (to.length) await vPush(to, `📢 แจ้งคิวเรือ Blue Shore
${thShort(trip.date)} · ${TRIP_SLOTS[trip.slot]} ไม่ว่างแล้วครับ`);
}


// ---------- Blue Shore expenses & fuel ----------
const FUEL_DEF = { cap1: 150, cap2: 150, l1: 150, l2: 150, price: 36, food: 699, log: [] };
async function getFuel() {
  const f = { ...FUEL_DEF, ...(await getSetting('bs_fuel', {})) };
  if (f.level != null && f.l1 === FUEL_DEF.l1 && f.l2 === FUEL_DEF.l2 && f.cap === 300) { f.l1 = f.l2 = Math.min(150, f.level / 2); }
  delete f.level; delete f.cap; return f;
}
function fuelStatus(trips, f) {
  const done = trips.filter(t => t.exp && (t.exp.fuel1 || t.exp.fuel2)).sort((a, b) => (b.exp.at || 0) - (a.exp.at || 0)).slice(0, 10);
  const av = k => done.length ? Math.round(done.reduce((a, t) => a + (t.exp[k] || 0), 0) / done.length * 10) / 10 : 10;
  const a1 = av('fuel1') || 10, a2 = av('fuel2') || 10;
  const d0 = todayBkk(), d2 = new Date(Date.parse(d0) + 2 * 864e5).toISOString().slice(0, 10);
  const up = trips.filter(t => t.status === 'confirmed' && t.date >= d0 && t.date <= d2 && !t.exp).length;
  const rounds = Math.min(Math.floor(f.l1 / a1), Math.floor(f.l2 / a2));
  const low = rounds < Math.max(1, up) || rounds < 2;
  return { l1: Math.round(f.l1), l2: Math.round(f.l2), cap1: f.cap1, cap2: f.cap2, a1, a2, rounds, upcoming: up, need1: Math.round(up * a1), need2: Math.round(up * a2), low,
    level: Math.round(f.l1 + f.l2), cap: f.cap1 + f.cap2, avg: Math.round(a1 + a2), need: Math.round(up * (a1 + a2)) };
}
const fuelLine = s => `⛽ น้ำมันคงเหลือ ถัง 1: ${s.l1}/${s.cap1} ล. · ถัง 2: ${s.l2}/${s.cap2} ล.\n   (ใช้เฉลี่ย ${s.a1}+${s.a2} ล./รอบ ≈ พอได้อีก ${s.rounds} รอบ)` +
  (s.low ? `\n⚠️ ${s.upcoming ? `มีคิว ${s.upcoming} รอบใน 3 วันนี้ ต้องใช้ ~${s.need1}+${s.need2} ล.` : 'เหลือไม่ถึง 2 รอบ'} — ควรเติมน้ำมันก่อนออกเรือ` : '');
async function recordExp(id, inp, by) {
  const trips = await getSetting('bs_trips', []), t = trips.find(x => x.id === id);
  if (!t) return { error: 'ไม่พบทริป' };
  const N = (v, max) => Math.max(0, Math.min(max, Math.round((Number(v) || 0) * 10) / 10));
  const f = await getFuel();
  const p1 = t.exp ? t.exp.fuel1 || 0 : 0, p2 = t.exp ? t.exp.fuel2 || 0 : 0;
  const wasLow = fuelStatus(trips, f).low;
  const exp = { food: inp.food === '' || inp.food == null ? f.food : N(inp.food, 100000), fuel1: N(inp.fuel1, 400), fuel2: N(inp.fuel2, 400), fuelPrice: t.exp?.fuelPrice || f.price,
    other: (Array.isArray(inp.other) ? inp.other : []).slice(0, 10).map(o => ({ n: String(o.n || '').trim().slice(0, 40), a: N(o.a, 100000) })).filter(o => o.n && o.a),
    note: String(inp.note || '').slice(0, 200), by, at: Date.now() };
  t.exp = exp;
  f.l1 = Math.max(0, Math.min(f.cap1, f.l1 - (exp.fuel1 - p1)));
  f.l2 = Math.max(0, Math.min(f.cap2, f.l2 - (exp.fuel2 - p2)));
  f.log = [...(f.log || []), { at: Date.now(), type: 'use', l1: exp.fuel1 - p1, l2: exp.fuel2 - p2, trip: t.id, by }].slice(-200);
  await saveTrips(trips); await setSetting('bs_fuel', f);
  const st = fuelStatus(trips, f);
  return { trip: t, fuel: { ...st, price: f.price, food: f.food }, warn: st.low && !wasLow };
}
function fuelFill(f, a, b, cost, by) {
  const N = v => Math.max(0, Math.round((Number(v) || 0) * 10) / 10);
  const x1 = a === 'full' ? f.cap1 - f.l1 : N(a), x2 = a === 'full' ? f.cap2 - f.l2 : N(b);
  const b1 = f.l1, b2 = f.l2; f.l1 = Math.min(f.cap1, f.l1 + x1); f.l2 = Math.min(f.cap2, f.l2 + x2); const r1 = f.l1 - b1, r2 = f.l2 - b2;
  f.log = [...(f.log || []), { at: Date.now(), type: 'fill', l1: Math.round(r1), l2: Math.round(r2), cost: N(cost), by }].slice(-200);
  return [r1, r2];
}
function expText(t, st) {
  const e = t.exp, lit = (e.fuel1 || 0) + (e.fuel2 || 0), fuel = Math.round(lit * (e.fuelPrice || 0)), oth = (e.other || []).reduce((a, o) => a + o.a, 0), cost = (e.food || 0) + fuel + oth;
  return [`✅ บันทึกสรุป ${thShort(t.date)} ${TRIP_SLOTS[t.slot]}`, `${t.name} · ${t.guests} ท่าน`, '',
    `⛽ เครื่อง 1: ${e.fuel1} ล. · เครื่อง 2: ${e.fuel2} ล. = ${lit} ล. × ${e.fuelPrice} = ${baht(fuel)}`,
    e.food ? `🍱 เซ็ตอาหาร ${baht(e.food)}` : '', ...(e.other || []).map(o => `• ${o.n} ${baht(o.a)}`),
    `💸 ค่าใช้จ่ายรวม ${baht(cost)}`, `ยอดทริป ${baht(t.total)}${t.commission ? ` · ค่าคอม ${baht(t.commission)}` : ''}`,
    `💰 กำไรรอบนี้ ${baht(t.total - (t.commission || 0) - cost)}`, '', fuelLine(st)].filter(x => x !== '').join('\n');
}
const expTotal = (e, price) => e ? (e.food || 0) + Math.round(((e.fuel1 || 0) + (e.fuel2 || 0)) * (e.fuelPrice || price || 0)) + (e.other || []).reduce((a, o) => a + (o.a || 0), 0) : 0;



// ---------- staff: summary & fuel by LINE chat ----------
async function staffCmd(e, key, txt, pb) {
  if (pb === 'menu|sum') { txt = 'สรุป'; pb = ''; } else if (pb === 'menu|fuel') { txt = 'น้ำมัน'; pb = ''; }
  let by = 'LINE';
  const who = async () => { try {
    const g = e.source?.groupId, u = e.source?.userId, tok = env('BLUESHORE_LINE_TOKEN') || env('VELA_LINE_TOKEN');
    if (u && tok) { const r = await fetch(g ? `https://api.line.me/v2/bot/group/${g}/member/${u}` : `https://api.line.me/v2/bot/profile/${u}`, { headers: { Authorization: 'Bearer ' + tok } }); if (r.ok) by = ((await r.json()).displayName || 'LINE') + ' (LINE)'; }
  } catch {} };
  const trips = await getSetting('bs_trips', []);
  const states = await getSetting('bs_staff_state', {});
  for (const k in states) if (Date.now() - (states[k].at || 0) > 3 * 3600e3) delete states[k];
  const setSt = async v => { if (v) states[key] = { ...v, at: Date.now() }; else delete states[key]; await setSetting('bs_staff_state', states); };
  const d0 = todayBkk(), y0 = new Date(Date.parse(d0) - 864e5).toISOString().slice(0, 10);
  const recent = trips.filter(t => t.status === 'confirmed' && (t.date === d0 || t.date === y0)).sort((a, b) => (a.date + a.slot > b.date + b.slot ? -1 : 1));
  const help = 'พิมพ์สรุปแบบนี้ครับ 👇\nสรุปเช้า 10\n(น้ำมันที่ใช้ 10 ลิตร/เครื่อง · เซ็ตอาหารใส่ให้อัตโนมัติ)\nมีค่าใช้จ่ายอื่นพิมพ์ต่อท้าย เช่น\nสรุปบ่าย 10 น้ำแข็ง 100\n\nเติมน้ำมัน: เติม 80 (ลิตร/ถัง) หรือ เติมเต็ม\nเช็กน้ำมัน: น้ำมัน';
  const parse = str => {
    const nums = []; let rest = str.replace(/^\s*(\d+(?:\.\d+)?)(?:\s+(\d+(?:\.\d+)?)(?=\s|$))?/, (m, a, b) => { nums.push(+a, b != null ? +b : +a); return ''; });
    if (nums.length < 2) return null;
    const other = []; let food = '';
    rest.replace(/([^\d\s][^\d]*?)\s*(\d+(?:\.\d+)?)/g, (m, n, a) => { n = n.trim(); if (/^(อาหาร|เซ็ต|เซ็ท)/.test(n)) food = +a; else other.push({ n, a: +a }); return ''; });
    return { fuel1: nums[0], fuel2: nums[1], other, food };
  };
  const save = async (t, inp) => {
    await who(); const r = await recordExp(t.id, inp, by); await setSt(null);
    const x = r.trip.exp, oth = (x.other || []).map(o => `${o.n} ${o.a}`).join(', ');
    await vReply(e.replyToken, `✅ บันทึก${t.slot === 'morning' ? 'รอบเช้า' : 'รอบบ่าย'} ${thShort(t.date)}\nน้ำมัน ${x.fuel1 === x.fuel2 ? x.fuel1 + ' ล./เครื่อง' : x.fuel1 + ' + ' + x.fuel2 + ' ล.'}${oth ? ' · ' + oth : ''}\nสรุปรวมแจ้งเวลา 19:00 ครับ`);
    return true;
  };
  const st = states[key];
  const EXTRA = { ice: ['🧊 น้ำแข็ง', [50, 100, 150, 200]], food: ['🍱 อาหาร', [200, 500, 699, 1000]], drink: ['🥤 เครื่องดื่ม', [100, 200, 300, 500]] };
  const fuelMenu = async (t) => {
    const f = await getFuel(), fs = fuelStatus(trips, f), a = Math.max(1, Math.round(fs.a1));
    const opts = [...new Set([a - 2, a, a + 2, a + 4].filter(x => x > 0))];
    await setSt({ trip: t.id, step: 'fuel', other: [] });
    await vReply(e.replyToken, `${thShort(t.date)} ${TRIP_SLOTS[t.slot]} · ${t.name}\n⛽ รอบนี้ใช้น้ำมันกี่ลิตร/เครื่อง?\n(กดปุ่ม หรือพิมพ์ตัวเลข)`,
      [...opts.map(x => qrPost(`${x} ล.${x === a ? ' (ปกติ)' : ''}`, 'sf|' + x, `น้ำมัน ${x} ลิตร/เครื่อง`)), qrPost('ยกเลิก', 'sc', 'ยกเลิก')]);
    return true;
  };
  const extraMenu = async (v) => {
    const list = (v.other || []).map(o => `• ${o.n} ${baht(o.a)}`).join('\n');
    await vReply(e.replyToken, `⛽ น้ำมัน ${v.fuel} ล./เครื่อง · 🍱 เซ็ตอาหาร (อัตโนมัติ)\n${list ? list + '\n' : ''}\nมีค่าใช้จ่ายอื่นไหม? กดเลือก หรือกด ✅ บันทึก`,
      [qrPost('✅ บันทึก', 'sd', 'บันทึก'), ...Object.entries(EXTRA).map(([k, [l]]) => qrPost(l, 'se|' + k, l)), qrPost('✏️ อื่น ๆ', 'se|other', 'อื่น ๆ'), qrPost('ยกเลิก', 'sc', 'ยกเลิก')]);
    return true;
  };
  const m = txt.match(/^สรุป\s*(เช้า|บ่าย)?\s*(.*)$/s);
  if (m) {
    const want = m[1] === 'เช้า' ? 'morning' : m[1] === 'บ่าย' ? 'sunset' : '';
    const cand = recent.filter(t => !want || t.slot === want);
    if (!cand.length) { await vReply(e.replyToken, want ? `ไม่พบทริป${m[1]}วันนี้หรือเมื่อวานในระบบ` : 'วันนี้และเมื่อวานไม่มีทริปในระบบครับ'); return true; }
    const t = cand.find(x => !x.exp) || cand[0];
    const inp = parse(m[2] || '');
    if (want && inp) return save(t, inp);
    if (want) return fuelMenu(t);
    if (!want && cand.length === 1 && !inp) return fuelMenu(cand[0]);
    await vReply(e.replyToken, 'เลือกรอบที่จะสรุปครับ', cand.slice(0, 4).map(x => qrPost(`${x.date === d0 ? '' : 'เมื่อวาน '}${x.slot === 'morning' ? 'เช้า' : 'บ่าย'}${x.exp ? ' ✓' : ''}`, 'sx|' + x.id, 'สรุปรอบ' + (x.slot === 'morning' ? 'เช้า' : 'บ่าย'))));
    return true;
  }
  if (pb === 'sc') { await setSt(null); await vReply(e.replyToken, 'ยกเลิกแล้วครับ'); return true; }
  if (pb.startsWith('sx|')) { const t = trips.find(x => x.id === pb.slice(3)); return t ? fuelMenu(t) : true; }
  if (st && st.step === 'fuel' && (pb.startsWith('sf|') || /^\s*\d+(\.\d+)?\s*$/.test(txt))) {
    const v = { ...st, fuel: Number(pb.startsWith('sf|') ? pb.slice(3) : txt), step: 'extra' }; await setSt(v); return extraMenu(v);
  }
  if (st && st.step === 'extra' && pb.startsWith('se|')) {
    const k = pb.slice(3);
    if (k === 'other') { await setSt({ ...st, step: 'amt', item: 'other' }); await vReply(e.replyToken, 'พิมพ์ชื่อรายการและจำนวนเงิน เช่น\nค่าจอดรถ 100'); return true; }
    const [l, amts] = EXTRA[k] || []; if (!l) return true;
    await setSt({ ...st, step: 'amt', item: k });
    await vReply(e.replyToken, `${l} เท่าไหร่? (กดปุ่ม หรือพิมพ์ตัวเลข)`, [...amts.map(a => qrPost(`${a} บาท`, 'sa|' + a, `${l} ${a}`)), qrPost('ย้อนกลับ', 'sb', 'ย้อนกลับ')]);
    return true;
  }
  if (st && st.step === 'amt' && pb === 'sb') { const v = { ...st, step: 'extra' }; await setSt(v); return extraMenu(v); }
  if (st && st.step === 'amt' && (pb.startsWith('sa|') || txt)) {
    let item;
    if (st.item === 'other') { const mm = txt.match(/^(.*?)\s*(\d+(?:\.\d+)?)\s*(?:บาท)?$/); if (!mm || !mm[1].trim()) { await vReply(e.replyToken, 'พิมพ์แบบนี้ครับ: ค่าจอดรถ 100'); return true; } item = { n: mm[1].trim().slice(0, 40), a: +mm[2] }; }
    else { const a = pb.startsWith('sa|') ? +pb.slice(3) : Number((txt.match(/\d+(?:\.\d+)?/) || [])[0]); if (!a) { await vReply(e.replyToken, 'พิมพ์เป็นตัวเลขครับ เช่น 100'); return true; } item = { n: EXTRA[st.item][0].replace(/^\S+\s/, ''), a }; }
    const v = { ...st, step: 'extra', other: [...(st.other || []), item] }; await setSt(v); return extraMenu(v);
  }
  if (st && st.step === 'extra' && pb === 'sd') {
    const t = trips.find(x => x.id === st.trip); if (!t) { await setSt(null); return true; }
    return save(t, { fuel1: st.fuel, fuel2: st.fuel, other: st.other || [], food: '' });
  }
  if (st && st.trip && !st.step && /^\s*\d/.test(txt)) { const inp = parse(txt); const t = trips.find(x => x.id === st.trip); if (inp && t) return save(t, inp); }
  if (/^เติม/.test(txt) || pb === 'fillfull') {
    const f = await getFuel();
    let r;
    if (pb === 'fillfull' || /^เติมเต็ม/.test(txt)) r = fuelFill(f, 'full', 0, 0, by);
    else { const n = txt.match(/(\d+(?:\.\d+)?)(?:\s+(\d+(?:\.\d+)?))?(?:\s+(\d+(?:\.\d+)?))?/); if (!n) { await vReply(e.replyToken, 'พิมพ์ลิตรที่เติมต่อถัง เช่น\nเติม 80\nหรือ "เติมเต็ม"', [qrPost('เติมเต็มทั้ง 2 ถัง', 'fillfull', 'เติมเต็มทั้ง 2 ถัง')]); return true; } r = fuelFill(f, n[1], n[2] ?? n[1], n[3] || 0, by); }
    await setSetting('bs_fuel', f);
    await vReply(e.replyToken, `✅ บันทึกเติมน้ำมัน ถัง 1 +${Math.round(r[0])} ล. · ถัง 2 +${Math.round(r[1])} ล.\nสรุปรวมแจ้งเวลา 19:00 ครับ`);
    return true;
  }
  if (/^(น้ำมัน|เช็กน้ำมัน|เช็คน้ำมัน)$/.test(txt)) { const f = await getFuel(); await vReply(e.replyToken, fuelLine(fuelStatus(trips, f))); return true; }
  if (/^(วิธีสรุป|ช่วยเหลือ|help)$/i.test(txt)) { await vReply(e.replyToken, help); return true; }
  return false;
}

let SEC = null;
function need(req, res, role) {
  const s = readSession(req, SEC.session);
  if (!s) { fail(res, 401, 'กรุณาเข้าสู่ระบบ'); return null; }
  if ((role === 'partner') !== (s.r === 'partner')) { fail(res, 403, role === 'partner' ? 'เฉพาะพันธมิตร' : 'ไม่มีสิทธิ์'); return null; }
  if (role === 'boat') { if (s.r !== 'boat' && s.r !== 'owner') { fail(res, 403, 'เฉพาะทีมเรือ Blue Shore'); return null; } }
  else if (s.r === 'boat') { fail(res, 403, 'ไม่มีสิทธิ์'); return null; }
  if (role === 'owner' && s.r !== 'owner') { fail(res, 403, 'เฉพาะเจ้าของ'); return null; }
  return s;
}
function printerOk(req) { return SEC.printer && req.query.key === SEC.printer; }

async function publicState(seat) {
  const [stock, fresh, markup] = await Promise.all([getStock(), getFresh(), getMarkup()]);
  const menu = MENU.M.map(m => ({ id: m.id, price: sell(m, markup), ok: available(m, stock, fresh) }));
  let mine = [], called = false;
  if (await isSeat(seat)) {
    const { data } = await db.from('orders').select('items').eq('seat', seat).order('id');
    mine = (data || []).flatMap(o => o.items.map(i => ({ id: i.id, qty: i.qty, price: i.price, status: i.status })));
    const { data: c } = await db.from('calls').select('seat').eq('seat', seat).maybeSingle();
    called = !!c;
  }
  return { menu, mine, called };
}

function kitchenText(o) {
  const k = o.items.filter(i => BY[i.id]?.dest === 'kitchen');
  const t = new Date(new Date(o.created_at).getTime() + 7 * 3600e3).toISOString().slice(11, 16);
  return [
    '      BLUE SHORE BAR', `   ใบสั่งอาหาร #${o.id}`, '', `   ที่นั่ง  ${o.seat}`, `   เวลา   ${t}`, '------------------------------',
    ...k.map(i => `${i.qty} x ${BY[i.id].name}`),
    ...(o.note ? ['------------------------------', 'หมายเหตุ: ' + o.note] : []),
    '------------------------------', 'พนักงานบาร์จะมารับอาหาร', '', '', ''
  ].join('\n');
}
async function nextPrintJob() {
  const { data } = await db.from('orders').select('*').eq('printed', false).order('id').limit(20);
  return (data || []).find(o => o.items.some(i => BY[i.id]?.dest === 'kitchen')) || null;
}


const xesc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
function eposXml(o) {
  const k = o.items.filter(i => BY[i.id]?.dest === 'kitchen');
  const t = new Date(new Date(o.created_at).getTime() + 7 * 3600e3).toISOString().slice(11, 16);
  const L = s => `<text lang="th">${xesc(s)}&#10;</text>`;
  return `<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">`
    + `<text align="center"/>` + `<text width="1" height="1" em="true"/>` + L('BLUE SHORE BAR')
    + `<text em="false"/>` + L(`ใบสั่งอาหาร #${o.id}`)
    + `<text width="2" height="2" em="true"/>` + L(`ที่นั่ง ${o.seat}`)
    + `<text width="1" height="1" em="false"/>` + L(`เวลา ${t}`)
    + `<text align="left"/>` + L('------------------------------------------')
    + `<text width="1" height="2" em="true"/>` + k.map(i => L(`${i.qty} x ${BY[i.id].name}`)).join('')
    + `<text width="1" height="1" em="false"/>`
    + (o.note ? L('------------------------------------------') + L('หมายเหตุ: ' + o.note) : '')
    + L('------------------------------------------') + `<text align="center"/>` + L('พนักงานบาร์จะมารับอาหาร')
    + `<feed line="3"/><cut type="feed"/></epos-print>`;
}


// ---------- inventory helpers ----------
const USED = () => new Set(MENU.M.flatMap(m => Object.keys(m.rec || {})));
const BOTTLE = new Set(['rumW','rumD','vodka','teq','gin','triple','curacao','peach','aperol','sangsom','jager','grena']);
const LITRE = new Set(['syrup','coco','pine','oj','cran','tea']);
function countUnit(k) { const u = MENU.ING[k][1]; if (u === 'ml' && BOTTLE.has(k)) return ['ขวด (700 ml)', 700]; if (u === 'ml' && LITRE.has(k)) return ['ลิตร', 1000]; return [u, 1]; }
function servingsLeft(stock) {
  return MENU.M.filter(m => m.rec).map(m => ({ id: m.id, left: Math.floor(Math.min(...Object.entries(m.rec).map(([k, q]) => (stock[k] ?? 0) / q))) }));
}

export default async function handler(req, res) {
  const action = req.query.action;
  try {
    SEC = await secrets();
    const raw = req.method === 'GET' || req.method === 'DELETE' ? '' : await readRaw(req);
    let body = {};
    if (raw && action !== 'line-webhook') { try { body = JSON.parse(raw); } catch { body = {}; } }

    switch (action) {
      // ---------- public ----------
      case 'menu': { const z = await getZones(); const mk = await getMarkup(); return send(res, 200, { ...MENU, M: MENU.M.map(m => ({ ...m, price: sell(m, mk) })), ZONES: z, SEATS: seatsOf(z) }); }
      case 'zones-save': {
        if (!need(req, res, 'staff')) return;
        const zs = Array.isArray(body.zones) ? body.zones : [];
        if (!zs.length || zs.length > 12) return fail(res, 400, 'ต้องมี 1–12 โซน');
        const out = [], used = new Set();
        for (const z of zs) {
          const p = String(z?.[0] || '').trim().toUpperCase(), n = String(z?.[1] || '').trim().slice(0, 30), c = Number(z?.[2]);
          if (!/^[A-Z]{1,2}$/.test(p)) return fail(res, 400, `รหัสโซน "${p || '-'}" ต้องเป็นตัวอักษรอังกฤษ 1–2 ตัว`);
          if (used.has(p)) return fail(res, 400, `รหัสโซน ${p} ซ้ำกัน`);
          if (!n) return fail(res, 400, `โซน ${p} ยังไม่มีชื่อ`);
          if (!Number.isInteger(c) || c < 1 || c > 60) return fail(res, 400, `จำนวนโต๊ะโซน ${p} ต้องเป็น 1–60`);
          used.add(p); out.push([p, n, c]);
        }
        const seats = seatsOf(out); if (new Set(seats).size !== seats.length) return fail(res, 400, 'รหัสโต๊ะซ้ำกับรหัสบ้านพัก ลองเปลี่ยนรหัสโซน');
        await setSetting('zones', out);
        return send(res, 200, { ok: true, ZONES: out, SEATS: seats });
      }
      case 'state': return send(res, 200, await publicState(req.query.seat));

      case 'order': {
        if (req.method !== 'POST') return fail(res, 405, 'POST only');
        const seat = body.seat; if (!(await isSeat(seat))) return fail(res, 400, 'ไม่พบที่นั่ง');
        const lines = (Array.isArray(body.items) ? body.items : []).filter(x => BY[x.id] && Number.isInteger(x.qty) && x.qty > 0 && x.qty <= 30);
        if (!lines.length || lines.length > 40) return fail(res, 400, 'ไม่มีรายการ');
        const [stock, fresh, markup, kitdisc] = await Promise.all([getStock(), getFresh(), getMarkup(), getKitDisc()]);
        // check availability with combined quantities
        const need = {};
        for (const l of lines) { const m = BY[l.id]; if (!available(m, stock, fresh)) return fail(res, 409, `${m.name} หมดแล้ว`); if (m.rec) for (const k in m.rec) need[k] = (need[k] || 0) + m.rec[k] * l.qty; }
        for (const k in need) if ((stock[k] ?? 0) < need[k]) return fail(res, 409, `วัตถุดิบไม่พอสำหรับออเดอร์นี้ (${MENU.ING[k][0]})`);
        if (isRoom(seat) && lines.some(l => BY[l.id].dest !== 'bar')) return fail(res, 400, 'จากห้องพักสั่งได้เฉพาะเครื่องดื่ม ถ้าต้องการอาหาร กรุณาจองโต๊ะที่บาร์ด้านล่าง');
        const items = lines.map(l => ({ id: l.id, qty: l.qty, price: sell(BY[l.id], markup), cost: cost(BY[l.id], kitdisc), ...(BY[l.id].dest === 'kitchen' ? { list: BY[l.id].price } : {}), status: 'new' }));
        const before = { ...stock };
        for (const k in need) stock[k] = Math.max(0, +(stock[k] - need[k]).toFixed(2));
        await setSetting('stock', stock);
        const note = String(body.note || '').slice(0, 200);
        const { data: o, error } = await db.from('orders').insert({ seat, note, items }).select().single();
        if (error) throw error;
        const total = items.reduce((a, i) => a + i.price * i.qty, 0);
        const lows = Object.keys(need).filter(k => before[k] > MENU.ING[k][3] && stock[k] <= MENU.ING[k][3]);
        await lineNotify(`${isRoom(seat) ? '🛎️ ส่งเครื่องดื่มขึ้นห้อง' : '🔔 ออเดอร์ใหม่'} #${o.id} · ${isRoom(seat) ? ROOMS.get(seat) + ' (' + seat + ')' : 'ที่นั่ง ' + seat}\n${itemsText(items)}${note ? '\nหมายเหตุ: ' + note : ''}\nยอดออเดอร์นี้ ${baht(total)} (ยังไม่ต้องเก็บเงิน · รวมบิลตอนลูกค้าขอเช็คบิล)`);
        if (lows.length) await lineNotify(`⚠️ ของใกล้หมด: ${lows.map(k => `${MENU.ING[k][0]} เหลือ ${stock[k]} ${MENU.ING[k][1]}`).join(', ')}`);
        return send(res, 200, { ok: true, id: o.id });
      }

      case 'reserve': {
        if (req.method !== 'POST') return fail(res, 405, 'POST only');
        const room = String(body.room || ''); if (!isRoom(room)) return fail(res, 400, 'จองได้จาก QR ในห้องพักเท่านั้น');
        const date = String(body.date || ''), time = String(body.time || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return fail(res, 400, 'กรุณาเลือกวันและเวลา');
        const people = Math.round(Number(body.people)); if (!(people >= 1 && people <= 30)) return fail(res, 400, 'จำนวน 1–30 ท่าน');
        const name = String(body.name || '').trim().slice(0, 60), phone = String(body.phone || '').replace(/[^\d+]/g, '').slice(0, 15);
        if (!name || phone.length < 9) return fail(res, 400, 'กรุณากรอกชื่อและเบอร์โทร');
        const note = String(body.note || '').slice(0, 200);
        const id = Date.now().toString(36);
        const list = (await getSetting('reservations', [])).filter(r => r.date >= new Date(Date.now() + 7 * 3600e3 - 864e5).toISOString().slice(0, 10)).slice(-300);
        list.push({ id, room, date, time, people, name, phone, note, done: false, at: new Date().toISOString() });
        await setSetting('reservations', list);
        await lineNotify(`📅 จองโต๊ะที่บาร์\n${ROOMS.get(room)} (${room})\nวันที่ ${date} เวลา ${time} · ${people} ท่าน\nชื่อ ${name} · โทร ${phone}${note ? '\nหมายเหตุ: ' + note : ''}`);
        return send(res, 200, { ok: true, id });
      }

      case 'reserve-done': {
        if (!need(req, res)) return;
        const list = await getSetting('reservations', []);
        const r = list.find(x => x.id === body.id); if (!r) return fail(res, 404, 'ไม่พบการจอง');
        r.done = !!body.done; await setSetting('reservations', list);
        return send(res, 200, { ok: true });
      }

      case 'call': {
        const seat = body.seat; if (!(await isSeat(seat))) return fail(res, 400, 'ไม่พบที่นั่ง');
        const { data: ex } = await db.from('calls').select('seat').eq('seat', seat).maybeSingle();
        if (!ex) { await db.from('calls').upsert({ seat }); await lineNotify(`🧾 ที่นั่ง ${seat} เรียกเช็กบิล`); }
        return send(res, 200, { ok: true });
      }

      // ---------- auth ----------
      case 'login': {
        const phone = String(body.phone || '').replace(/\D/g, ''), pin = String(body.pin || '');
        if (phone.length < 9 || pin.length < 4) return fail(res, 400, 'กรอกเบอร์และรหัส PIN ให้ครบ');
        let { data: u } = await db.from('users').select('*').eq('phone', phone).maybeSingle();
        if (!u) {
          // first owner bootstrap from Vercel env
          const { count } = await db.from('users').select('phone', { count: 'exact', head: true });
          if (!count && phone === env('OWNER_PHONE').replace(/\D/g, '') && pin === env('OWNER_PIN')) {
            u = { phone, name: 'เจ้าของ', role: 'owner', pin_hash: hashPin(phone, pin, SEC.session) };
            await db.from('users').insert(u);
          } else return fail(res, 401, 'เบอร์หรือรหัส PIN ไม่ถูกต้อง');
        }
        if (u.pin_hash !== hashPin(phone, pin, SEC.session)) return fail(res, 401, 'เบอร์หรือรหัส PIN ไม่ถูกต้อง');
        res.setHeader('Set-Cookie', makeCookie(u, SEC.session));
        return send(res, 200, { ok: true, role: u.role, name: u.name });
      }
      case 'logout': res.setHeader('Set-Cookie', 'bs=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax'); return send(res, 200, { ok: true });
      case 'me': { const s = readSession(req, SEC.session); return send(res, 200, s ? { role: s.r, name: s.n, phone: s.p } : { role: null }); }

      // ---------- Tanya houses / rooms ----------
      case 'houses': {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', req.query.t ? 'no-store' : 'public, s-maxage=20');
        const list = await getSetting('tanya_houses', null) || TANYA_HOUSES;
        res.statusCode = 200; res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.end(JSON.stringify({ houses: list }));
      }
      case 'houses-save': {
        if (!need(req, res)) return;
        const src = Array.isArray(body.houses) ? body.houses : null;
        if (!src || src.length > 300) return fail(res, 400, 'ข้อมูลไม่ถูกต้อง');
        const S = (v, n) => String(v ?? '').trim().slice(0, n), seen = new Set(), out = [];
        const okUrl = u => /^https:\/\/[^\s"'<>()]+$/.test(u);
        for (const h of src) {
          const id = S(h.id, 30);
          if (!/^[\w-]+$/.test(id) || seen.has(id)) return fail(res, 400, 'รหัสห้องซ้ำหรือไม่ถูกต้อง: ' + id);
          seen.add(id);
          const th = S(h.th, 120);
          if (!th) return fail(res, 400, 'ใส่ชื่อห้องภาษาไทยให้ครบ (' + id + ')');
          out.push({ id, gth: S(h.gth, 80) || 'ห้องพัก', gen: S(h.gen, 80), th, en: S(h.en, 120), dth: S(h.dth, 1500), den: S(h.den, 1500),
            rate: Math.max(0, Math.min(1e6, Math.round(Number(h.rate) || 0))), cap: Math.max(1, Math.min(60, Math.round(Number(h.cap) || 1))),
            photos: (Array.isArray(h.photos) ? h.photos : []).map(u => S(u, 500)).filter(okUrl).slice(0, 12),
            pos: /^[a-z0-9% ]{0,30}$/.test(h.pos || '') ? (h.pos || '') : '',
            status: ['open', 'soon', 'hidden'].includes(h.status) ? h.status : 'open' });
        }
        await setSetting('tanya_houses', out);
        return send(res, 200, { ok: true, houses: out });
      }

      // ---------- Tanya activities (cards) ----------
      case 'acts': {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', req.query.t ? 'no-store' : 'public, s-maxage=20');
        const list = await getSetting('tanya_acts', null) || TANYA_ACTS;
        res.statusCode = 200; res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.end(JSON.stringify({ acts: list }));
      }
      case 'acts-save': {
        if (!need(req, res)) return;
        const src = Array.isArray(body.acts) ? body.acts : null;
        if (!src || src.length > 60) return fail(res, 400, 'ข้อมูลไม่ถูกต้อง');
        const S = (v, n) => String(v ?? '').trim().slice(0, n), seen = new Set(), out = [];
        const okUrl = u => /^https:\/\/[^\s"'<>()]+$/.test(u);
        for (const a of src) {
          const id = S(a.id, 30);
          if (!/^[\w-]+$/.test(id) || seen.has(id)) return fail(res, 400, 'รหัสกิจกรรมซ้ำหรือไม่ถูกต้อง: ' + id);
          seen.add(id);
          const th = S(a.th, 120);
          if (!th) return fail(res, 400, 'ใส่ชื่อกิจกรรมภาษาไทยให้ครบ');
          const link = S(a.link, 400);
          if (link && !okUrl(link) && !/^\/[\w\-/#?=&.]*$/.test(link)) return fail(res, 400, 'ลิงก์ต้องขึ้นต้นด้วย https:// หรือ /');
          out.push({ id, tag: S(a.tag, 40), th, en: S(a.en, 120), dth: S(a.dth, 1500), den: S(a.den, 1500),
            photos: (Array.isArray(a.photos) ? a.photos : []).map(u => S(u, 500)).filter(okUrl).slice(0, 15),
            pos: /^[a-z0-9% ]{0,30}$/.test(a.pos || '') ? (a.pos || '') : '', icon: S(a.icon, 8),
            link, lth: S(a.lth, 60), len: S(a.len, 60), feat: !!a.feat, status: a.status === 'hidden' ? 'hidden' : 'open' });
        }
        await setSetting('tanya_acts', out);
        return send(res, 200, { ok: true, acts: out });
      }

      // ---------- Blue Shore trips: queue, partners, commission ----------
      case 'crew-login': {
        const phone = String(body.phone || '').replace(/\D/g, ''), pin = String(body.pin || '');
        if (phone.length < 9 || pin.length < 4) return fail(res, 400, 'กรอกเบอร์และรหัส PIN ให้ครบ');
        const c = (await getSetting('bs_crew', [])).find(x => x.phone === phone && x.active);
        if (c && c.pin_hash === hashPin('C' + phone, pin, SEC.session)) {
          res.setHeader('Set-Cookie', makeCookie({ phone: c.id, role: 'boat', name: c.name }, SEC.session));
          return send(res, 200, { ok: true, role: 'boat', crewRole: c.role, name: c.name });
        }
        const { data: u } = await db.from('users').select('*').eq('phone', phone).eq('role', 'owner').maybeSingle();
        if (u && u.pin_hash === hashPin(phone, pin, SEC.session)) { res.setHeader('Set-Cookie', makeCookie(u, SEC.session)); return send(res, 200, { ok: true, role: 'owner', name: u.name }); }
        return fail(res, 401, 'เบอร์หรือรหัส PIN ไม่ถูกต้อง');
      }
      case 'crew-save': {
        if (!need(req, res, 'owner')) return;
        const old = await getSetting('bs_crew', []), src = Array.isArray(body.crew) ? body.crew : null;
        if (!src || src.length > 50) return fail(res, 400, 'ข้อมูลไม่ถูกต้อง');
        const out = [], phones = new Set();
        for (const c of src) {
          const name = String(c.name || '').trim().slice(0, 40), phone = String(c.phone || '').replace(/\D/g, '');
          if (!name || phone.length < 9) return fail(res, 400, 'ใส่ชื่อและเบอร์ทีมงานให้ครบ');
          if (phones.has(phone)) return fail(res, 400, 'เบอร์ซ้ำ: ' + phone); phones.add(phone);
          const id = /^[a-z0-9]{6,20}$/.test(c.id || '') ? c.id : newId(), prev = old.find(x => x.id === id), pin = String(c.pin || '');
          if (pin && !/^\d{4,8}$/.test(pin)) return fail(res, 400, 'PIN 4–8 หลัก');
          const pin_hash = pin ? hashPin('C' + phone, pin, SEC.session) : prev && prev.phone === phone ? prev.pin_hash : '';
          if (!pin_hash) return fail(res, 400, 'ตั้ง PIN ให้ ' + name);
          out.push({ id, name, phone, pin_hash, role: c.role === 'admin' ? 'admin' : 'captain', active: c.active !== false });
        }
        await setSetting('bs_crew', out);
        return send(res, 200, { ok: true, crew: out.map(({ pin_hash, ...c }) => c) });
      }
      case 'trip-avail': {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'public, s-maxage=15');
        const [trips, blocks] = await Promise.all([getSetting('bs_trips', []), getSetting('bs_blocks', {})]);
        const busy = {};
        for (const t of trips) if (t.status === 'confirmed' && t.date >= todayBkk()) busy[t.date + '|' + t.slot] = 'full';
        for (const k in blocks) if (k.slice(0, 10) >= todayBkk()) busy[k] = 'closed';
        return send(res, 200, { busy });
      }
      case 'trip-request': {
        res.setHeader('Access-Control-Allow-Origin', '*');
        if (req.method !== 'POST') return send(res, 200, { ok: true });
        const t = tripFrom(body); if (t.error) return fail(res, 400, t.error);
        const trips = await getSetting('bs_trips', []);
        if (await slotBusy(trips, t.date, t.slot)) return fail(res, 409, 'รอบนี้เต็มแล้ว กรุณาเลือกวันหรือรอบอื่น');
        // affiliate link: /boat?ref=<partner id>. No commission when partners book for themselves.
        const rf = String(body.ref || ''), ph = x => String(x || '').replace(/\D/g, '').replace(/^66/, '0');
        const ap = rf ? (await getSetting('bs_partners', [])).find(x => x.id === rf && x.active && ph(x.phone) !== ph(t.phone)) : null;
        const trip = { ...t, id: newId(), source: 'web', partner: ap ? ap.id : '', payer: 'us', commission: commFor(ap, t.guests), status: 'pending', paid: false, at: Date.now() };
        await saveTrips([...trips, trip]);
        if (ap?.line?.length) await vPush(ap.line, `🔗 มีลูกค้าส่งคำขอจองผ่านลิงก์ของคุณ\n${thShort(t.date)} · ${TRIP_SLOTS[t.slot]} · ${t.guests} ท่าน\nค่าคอม ${baht(trip.commission)} (ได้เมื่อทีมงานยืนยันและจบทริป)`).catch(() => {});
        return send(res, 200, { ok: true, id: trip.id });
      }
      case 'trip-get': {
        res.setHeader('Access-Control-Allow-Origin', '*');
        const all = await getSetting('bs_trips', []);
        const t = all.find(x => x.id === String(req.query.id || ''));
        if (!t || Date.now() - (t.at || 0) > 10 * 60e3) return fail(res, 404, 'ไม่พบ');
        const p = (await getSetting('bs_partners', [])).find(x => x.id === t.partner);
        const out = { trip: { ...t }, partnerName: p ? p.name : '' };
        if (req.query.mark && !t.notified) { t.notified = true; await saveTrips(all); }
        return send(res, 200, out);
      }
      case 'trips': {
        const ss = need(req, res, 'boat'); if (!ss) return;
        const crew = await getSetting('bs_crew', []);
        const me = ss.r === 'boat' ? crew.find(x => x.id === ss.p && x.active) : null;
        if (ss.r === 'boat' && !me) return fail(res, 401, 'บัญชีทีมงานถูกปิด');
        if (me && me.role !== 'admin') {
          const [trips, blocks] = await Promise.all([getSetting('bs_trips', []), getSetting('bs_blocks', {})]);
          return send(res, 200, { role: 'captain', trips: trips.map(({ total, commission, paid, payMethod, payNote, payer, ...t }) => t), blocks, partners: (await getSetting('bs_partners', [])).map(p => ({ id: p.id, name: p.name, active: p.active })), links: [], staffLine: [] });
        }
        const [trips, blocks, partners] = await Promise.all([getSetting('bs_trips', []), getSetting('bs_blocks', {}), getSetting('bs_partners', [])]);
        return send(res, 200, { trips, blocks, partners: partners.map(({ pin_hash, ...p }) => p), links: await getSetting('bs_line_links', []), staffLine: await getSetting('bs_staff_line', []), role: me ? 'admin' : 'owner', crew: me ? [] : crew.map(({ pin_hash, ...c }) => c) });
      }
      case 'trip-save': {
        const s = need(req, res, 'boat'); if (!s) return;
        const trips = await getSetting('bs_trips', []);
        const partners = await getSetting('bs_partners', []);
        if (body.id) {
          const t = trips.find(x => x.id === body.id); if (!t) return fail(res, 404, 'ไม่พบการจอง');
          if (body.status && ['pending', 'confirmed', 'cancelled'].includes(body.status)) {
            if (body.status === 'confirmed' && t.status !== 'confirmed' && await slotBusy(trips, t.date, t.slot, t.id)) return fail(res, 409, 'รอบนี้มีการจองที่ยืนยันแล้ว');
            if (body.status === 'confirmed' && t.status !== 'confirmed') t._ann = 1;
            t.status = body.status;
          }
          if ('paid' in body) { t.paid = !!body.paid; t.payMethod = t.paid ? (['cash', 'transfer', 'deducted', 'offline', 'other'].includes(body.payMethod) ? body.payMethod : (t.payMethod || 'transfer')) : ''; t.paidAt = t.paid ? Date.now() : 0; }
          if ('payNote' in body) t.payNote = String(body.payNote || '').slice(0, 120);
          if (body.payer === 'us' || body.payer === 'partner') t.payer = body.payer;
          if ('partner' in body) { const p = partners.find(x => x.id === body.partner); t.partner = p ? p.id : ''; t.commission = commFor(p, t.guests); if (!p) t.payer = 'us'; }
          if ('note' in body) t.note = String(body.note || '').slice(0, 300);
          const ann = t._ann; delete t._ann;
          t.by = s.n; await saveTrips(trips);
          if (ann) await announceClosed(t);
          if (ann && t.source === 'web' && t.partner) { const ap = partners.find(x => x.id === t.partner); if (ap?.active && ap.line?.length) await vPush(ap.line, `✅ ทริปจากลิงก์ของคุณยืนยันแล้ว\n${thShort(t.date)} · ${TRIP_SLOTS[t.slot]} · ${t.guests} ท่าน\nค่าคอม ${baht(t.commission)} เคลียร์หลังจบทริป`).catch(() => {}); }
          return send(res, 200, { ok: true, trip: t });
        }
        const t = tripFrom(body); if (t.error) return fail(res, 400, t.error);
        if (await slotBusy(trips, t.date, t.slot)) return fail(res, 409, 'รอบนี้เต็มหรือปิดอยู่');
        const p = partners.find(x => x.id === body.partner);
        const trip = { ...t, id: newId(), source: 'admin', partner: p ? p.id : '', payer: p && body.payer === 'partner' ? 'partner' : 'us', commission: commFor(p, t.guests), status: 'confirmed', paid: false, at: Date.now(), by: s.n };
        await saveTrips([...trips, trip]); await announceClosed(trip); return send(res, 200, { ok: true, trip });
      }
      case 'trip-block': {
        if (!need(req, res, 'boat')) return;
        const date = String(body.date || ''), slot = String(body.slot || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !TRIP_SLOTS[slot]) return fail(res, 400, 'ข้อมูลไม่ถูกต้อง');
        const blocks = await getSetting('bs_blocks', {}), k = date + '|' + slot;
        if (body.closed) blocks[k] = String(body.reason || 'ปิดรอบ').slice(0, 60); else delete blocks[k];
        for (const x in blocks) if (x.slice(0, 10) < todayBkk()) delete blocks[x];
        await setSetting('bs_blocks', blocks); return send(res, 200, { ok: true, blocks });
      }
      case 'partners-save': {
        if (!need(req, res, 'owner')) return;
        const old = await getSetting('bs_partners', []), src = Array.isArray(body.partners) ? body.partners : null;
        if (!src || src.length > 100) return fail(res, 400, 'ข้อมูลไม่ถูกต้อง');
        const out = [], phones = new Set();
        for (const p of src) {
          const name = String(p.name || '').trim().slice(0, 60), phone = String(p.phone || '').replace(/\D/g, '');
          if (!name || phone.length < 9) return fail(res, 400, 'ใส่ชื่อและเบอร์พันธมิตรให้ครบ');
          if (phones.has(phone)) return fail(res, 400, 'เบอร์พันธมิตรซ้ำ: ' + phone); phones.add(phone);
          const id = /^[a-z0-9]{6,20}$/.test(p.id || '') ? p.id : newId();
          const prev = old.find(x => x.id === id);
          const pin = String(p.pin || '');
          if (pin && !/^\d{4,8}$/.test(pin)) return fail(res, 400, 'PIN 4–8 หลัก');
          const pin_hash = pin ? hashPin('P' + phone, pin, SEC.session) : prev && prev.phone === phone ? prev.pin_hash : '';
          // no PIN = link only, cannot log in to the partner page
          out.push({ id, name, phone, pin_hash, line: prev?.line || [], rate: Math.max(0, Math.min(100000, Math.round(Number(p.rate) || 0))), active: p.active !== false });
        }
        await setSetting('bs_partners', out);
        return send(res, 200, { ok: true, partners: out.map(({ pin_hash, ...p }) => p) });
      }
      case 'partner-login': {
        const phone = String(body.phone || '').replace(/\D/g, ''), pin = String(body.pin || '');
        const p = (await getSetting('bs_partners', [])).find(x => x.phone === phone && x.active);
        if (!p || !p.pin_hash || !pin || p.pin_hash !== hashPin('P' + phone, pin, SEC.session)) return fail(res, 401, 'เบอร์หรือรหัส PIN ไม่ถูกต้อง');
        res.setHeader('Set-Cookie', makeCookie({ phone: p.id, role: 'partner', name: p.name }, SEC.session));
        return send(res, 200, { ok: true, name: p.name });
      }
      case 'partner-me': {
        const s = need(req, res, 'partner'); if (!s) return;
        const p = (await getSetting('bs_partners', [])).find(x => x.id === s.p && x.active);
        if (!p) return fail(res, 401, 'บัญชีพันธมิตรถูกปิด');
        // customers who came through the link gave their contacts to Blue Shore, not to the partner
        const trips = (await getSetting('bs_trips', [])).filter(t => t.partner === p.id).map(t => t.source === 'web' ? { id: t.id, date: t.date, slot: t.slot, guests: t.guests, total: t.total, commission: t.commission, status: t.status, paid: t.paid, payMethod: t.payMethod, source: 'web', name: 'ลูกค้าจากลิงก์' } : t);
        return send(res, 200, { id: p.id, name: p.name, rate: p.rate, trips });
      }
      case 'partner-book': {
        const s = need(req, res, 'partner'); if (!s) return;
        const p = (await getSetting('bs_partners', [])).find(x => x.id === s.p && x.active);
        if (!p) return fail(res, 401, 'บัญชีพันธมิตรถูกปิด');
        const t = tripFrom(body); if (t.error) return fail(res, 400, t.error);
        const trips = await getSetting('bs_trips', []);
        if (await slotBusy(trips, t.date, t.slot)) return fail(res, 409, 'รอบนี้เต็มแล้ว กรุณาเลือกวันหรือรอบอื่น');
        const trip = { ...t, id: newId(), source: 'partner', partner: p.id, payer: 'us', commission: commFor(p, t.guests), status: 'confirmed', paid: false, at: Date.now(), by: p.name };
        await saveTrips([...trips, trip]);
        await announceClosed(trip, '');
        return send(res, 200, { ok: true, trip });
      }

      case 'blueshore-line':
      case 'vela-line': {
        // LINE OA @770nmsyh webhook: group join, partner link requests, partner bookings by chat
        const secret = (env('BLUESHORE_LINE_SECRET') || env('VELA_LINE_SECRET'));
        if (!secret) return send(res, 200, { ok: true, note: 'no secret' });
        const sig = crypto.createHmac('sha256', secret).update(raw).digest('base64');
        if (sig !== req.headers['x-line-signature']) return send(res, 401, { error: 'bad signature', slen: secret.length });
        const evs = (JSON.parse(raw || '{}').events) || [];
        for (const e of evs) {
          const gid = e.source?.groupId || e.source?.roomId;
          if (e.type === 'join' && gid) { await vReply(e.replyToken, 'Blue Shore เข้ากลุ่มแล้ว ✅\nGroup ID: ' + gid); continue; }
          const uid = e.source?.userId;
          // ---- staff commands: in the Blue Shore team group, or the owner's own chat ----
          const ownerIds = vOwners().filter(x => x.startsWith('U'));
          const staffIds = (await getSetting('bs_staff_line', [])).map(x => x.uid);
          if ((gid && gid === VGROUP()) || (!gid && uid && (ownerIds.includes(uid) || staffIds.includes(uid)))) {
            const stxt = e.type === 'message' && e.message?.type === 'text' ? String(e.message.text || '').trim() : '';
            const spb = e.type === 'postback' ? String(e.postback?.data || '') : '';
            if (await staffCmd(e, uid || gid, stxt, spb)) continue;
            if (gid) continue;
            if (stxt && staffIds.includes(uid)) { await vReply(e.replyToken, 'เมนูทีม Blue Shore 🛥️\nกดปุ่มด้านล่าง หรือพิมพ์ "สรุป"', [qrPost('📝 สรุปรอบ', 'menu|sum', 'สรุป'), qrPost('⛽ เช็กน้ำมัน', 'menu|fuel', 'น้ำมัน'), qrPost('⛽ เติมเต็ม', 'fillfull', 'เติมเต็มทั้ง 2 ถัง')]); continue; }
          }
          if (!uid || gid) continue;
          const isText = e.type === 'message' && e.message?.type === 'text';
          if (!isText && e.type !== 'postback') continue;
          const txt = isText ? String(e.message.text || '').trim() : '';
          const partners = await getSetting('bs_partners', []);
          const p = partners.find(x => x.active && (x.line || []).includes(uid));
          const sm = txt.match(/^ผูก(?:บัญชี)?พนักงาน\s*([\d\s-]{9,})$/);
          if (sm) {
            const phone = sm[1].replace(/\D/g, '');
            const u = (await getSetting('bs_crew', [])).find(x => x.active && x.phone === phone);
            if (!u) { await vReply(e.replyToken, 'ไม่พบเบอร์นี้ในทีมเรือ Blue Shore กรุณาให้เจ้าของเพิ่มเบอร์ในหน้าทีมงานก่อนครับ'); continue; }
            let name = '';
            try { const pr = await fetch('https://api.line.me/v2/bot/profile/' + uid, { headers: { Authorization: 'Bearer ' + (env('BLUESHORE_LINE_TOKEN') || env('VELA_LINE_TOKEN')) } }); name = (await pr.json()).displayName || ''; } catch {}
            const links = (await getSetting('bs_line_links', [])).filter(x => x.uid !== uid);
            links.push({ uid, name, type: 'staff', staff: u.name, phone, at: Date.now() });
            await setSetting('bs_line_links', links.slice(-50));
            await vReply(e.replyToken, `ส่งคำขอผูกไลน์พนักงาน "${u.name}" แล้ว ✅\nรอเจ้าของอนุมัติ แล้วจะแจ้งกลับทางนี้ครับ`);
            await vPush(vOwnerOnly(), `🔗 คำขอผูกไลน์พนักงาน\n${u.name} (${phone}) ← LINE: ${name || uid.slice(0, 8)}\nอนุมัติที่ https://www.tanyasamaesarn.com/boat/staff (แท็บพันธมิตร)`);
            continue;
          }
          const m = txt.match(/^ผูกบัญชี(?:พันธมิตร)?\s*([\d\s-]{9,})$/);
          if (m) {
            const phone = m[1].replace(/\D/g, ''), cand = partners.find(x => x.active && x.phone === phone);
            if (!cand) { await vReply(e.replyToken, 'ไม่พบเบอร์นี้ในรายชื่อพันธมิตร กรุณาติดต่อ Blue Shore'); continue; }
            let name = '';
            try { const pr = await fetch('https://api.line.me/v2/bot/profile/' + uid, { headers: { Authorization: 'Bearer ' + (env('BLUESHORE_LINE_TOKEN') || env('VELA_LINE_TOKEN')) } }); name = (await pr.json()).displayName || ''; } catch {}
            const links = (await getSetting('bs_line_links', [])).filter(x => x.uid !== uid);
            links.push({ uid, name, partner: cand.id, at: Date.now() });
            await setSetting('bs_line_links', links.slice(-50));
            await vReply(e.replyToken, `ส่งคำขอผูกไลน์กับ "${cand.name}" แล้ว ✅\nรอ Blue Shore อนุมัติ แล้วจะแจ้งกลับทางนี้ครับ`);
            await vPush(vOwnerOnly(), `🔗 คำขอผูกไลน์พันธมิตร\n${cand.name} ← LINE: ${name || uid.slice(0, 8)}\nอนุมัติที่ https://www.tanyasamaesarn.com/boat/staff (แท็บพันธมิตร)`);
            continue;
          }
          if (!p) continue; // ลูกค้าทั่วไป ให้ข้อความตอบกลับอัตโนมัติของ OA ทำงานตามปกติ

          // ---- partner conversation (buttons) ----
          const states = await getSetting('bs_line_state', {});
          for (const k in states) if (Date.now() - (states[k].at || 0) > 60 * 60e3) delete states[k];
          const st = states[uid] || null;
          const saveSt = async v => { if (v) states[uid] = { ...v, at: Date.now() }; else delete states[uid]; await setSetting('bs_line_state', states); };
          let pb = e.type === 'postback' ? String(e.postback?.data || '') : '';
          let pickDate = e.postback?.params?.date || '';
          const tq = txt.match(/^(?:คิวว่าง|เช็คคิว|เช็กคิว|คิว)\s*(.+)$/);
          if (tq && parseThDate(tq[1])) { pb = 'pick'; pickDate = parseThDate(tq[1]); }
          const QR = {
            pick: qrPick('📅 เช็กคิว / จอง'),
            call: qrPost('📞 ให้โทรกลับ', 'call', 'ขอให้ Blue Shore โทรกลับ'),
          };
          const menu = () => vReply(e.replyToken, `สวัสดีครับ ${p.name} 🙏\nกดปุ่มด้านล่างได้เลย\n📅 เลือกวันที่ลูกค้าต้องการ → ระบบบอกว่าว่างไหม แล้วกดจองได้ทันที\n📞 ให้ Blue Shore โทรกลับ`, [QR.pick, qrPost('💰 ค่าคอม', 'com', 'ค่าคอม'), qrPost('🔗 ลิงก์ของฉัน', 'aff', 'ลิงก์'), QR.call]);

          if (pb === 'com' || /^(ค่าคอม|เช็คค่าคอม|เช็กค่าคอม|ยอดค่าคอม)$/.test(txt)) {
            const mon = todayBkk().slice(0, 7), mine = (await getSetting('bs_trips', [])).filter(t => t.partner === p.id);
            const ok = mine.filter(t => t.status === 'confirmed'), mt = ok.filter(t => t.date.slice(0, 7) === mon);
            const sum = l => l.reduce((x, t) => x + (t.commission || 0), 0), due = ok.filter(t => !t.paid && t.date <= todayBkk());
            const next = ok.filter(t => t.date > todayBkk()).sort((x, y) => x.date < y.date ? -1 : 1).slice(0, 5), wait = mine.filter(t => t.status === 'pending' && t.date >= todayBkk());
            await vReply(e.replyToken, [`💰 ค่าคอมของ ${p.name}`, `ทริปเดือนนี้ ${mt.length} รอบ · ค่าคอม ${baht(sum(mt))}`, `ถึงวันเดินทางแล้ว รอเคลียร์ ${baht(sum(due))} (${due.length} รอบ)`,
              wait.length ? `รอทีมงานยืนยัน ${wait.length} รอบ` : '', next.length ? '\nรอบที่กำลังจะถึง\n' + next.map(t => `• ${thShort(t.date)} ${TRIP_SLOTS[t.slot]} · ${t.guests} ท่าน · ${baht(t.commission)}`).join('\n') : ''].filter(Boolean).join('\n'), [qrPost('🔗 ลิงก์ของฉัน', 'aff', 'ลิงก์'), QR.pick]);
            continue;
          }
          if (pb === 'aff' || /^(ลิงก์|ลิ้งค์|ลิ้งก์|ลิงค์|ลิ้ง|ลิงก์ของฉัน)$/.test(txt)) {
            await vReply(e.replyToken, `🔗 ลิงก์แนะนำของคุณ ส่งต่อให้ลูกค้าได้เลย\nhttps://www.tanyasamaesarn.com/boat/?ref=${p.id}\n\nค่าคอม ${baht(p.rate)} ต่อรอบ + 100 บาท ต่อท่านที่ 9–12`, [qrPost('💰 ค่าคอม', 'com', 'ค่าคอม'), QR.pick]);
            continue;
          }
          if (pb === 'call' || /^(โทรกลับ|ให้โทรกลับ|โทร)$/.test(txt)) {
            const ctx = st && st.date ? `\nกำลังดูวันที่: ${thShort(st.date)}${st.slot ? ' ' + TRIP_SLOTS[st.slot] : ''}` : '';
            await vPush(vOwners(), `📞 พันธมิตรขอให้โทรกลับ\n${p.name} · โทร ${p.phone}${ctx}`);
            await vReply(e.replyToken, `รับเรื่องแล้วครับ 📞\nBlue Shore จะโทรกลับที่เบอร์ ${p.phone} โดยเร็วที่สุด`, [QR.pick]);
            continue;
          }
          if (pb === 'pick' && pickDate) {
            const d = pickDate;
            if (d < todayBkk()) { await vReply(e.replyToken, 'เลือกวันที่ตั้งแต่วันนี้เป็นต้นไปครับ', [QR.pick]); continue; }
            const trips = await getSetting('bs_trips', []), blocks = await getSetting('bs_blocks', {});
            const free = sl => !(trips.some(t => t.status === 'confirmed' && t.date === d && t.slot === sl) || blocks[d + '|' + sl]);
            const opts = Object.keys(TRIP_SLOTS).filter(free);
            await saveSt({ date: d });
            if (!opts.length) { await vReply(e.replyToken, `คิวเรือ ${thShort(d)}\n❌ ไม่ว่างทั้ง 2 รอบ\nเลือกวันอื่น หรือให้ Blue Shore โทรกลับครับ`, [QR.pick, QR.call]); continue; }
            await vReply(e.replyToken, `คิวเรือ ${thShort(d)}\n• ${TRIP_SLOTS.morning}: ${free('morning') ? '✅ ว่าง' : '❌ ไม่ว่าง'}\n• ${TRIP_SLOTS.sunset}: ${free('sunset') ? '✅ ว่าง' : '❌ ไม่ว่าง'}\n\nกดรอบที่ต้องการจองได้เลยครับ`,
              [...opts.map(sl => qrPost('จอง' + TRIP_SLOTS[sl].slice(0, 7), 'slot|' + d + '|' + sl, 'จอง' + TRIP_SLOTS[sl])), QR.pick, QR.call]);
            continue;
          }
          if (pb.startsWith('slot|')) {
            const [, d, sl] = pb.split('|');
            if (!TRIP_SLOTS[sl]) continue;
            await saveSt({ date: d, slot: sl, step: 'info' });
            await vReply(e.replyToken, `${thShort(d)} · ${TRIP_SLOTS[sl]}\nพิมพ์ข้อมูลลูกค้าในข้อความเดียว: จำนวนคน ชื่อ เบอร์\nเช่น  6 สมชาย 0812345678`, [qrPost('ยกเลิก', 'cancel', 'ยกเลิก')]);
            continue;
          }
          if (pb === 'cancel' || /^ยกเลิก$/.test(txt)) { await saveSt(null); await menu(); continue; }
          if (st && st.step === 'info' && txt) {
            const phone = (txt.match(/(?:\+?66|0)[\d\s-]{8,11}/) || [''])[0].replace(/[^\d]/g, '').replace(/^66/, '0');
            const rest = txt.replace(/(?:\+?66|0)[\d\s-]{8,11}/, ' ');
            const g = parseInt((rest.match(/\d{1,2}/) || [''])[0], 10);
            const name = rest.replace(/\d{1,2}\s*(?:คน|ท่าน)?/, ' ').replace(/\s+/g, ' ').trim();
            const t = tripFrom({ date: st.date, slot: st.slot, guests: g, name, phone });
            if (t.error) { await vReply(e.replyToken, '⚠️ ' + t.error + '\nพิมพ์ใหม่แบบนี้ครับ: 6 สมชาย 0812345678', [qrPost('ยกเลิก', 'cancel', 'ยกเลิก')]); continue; }
            await saveSt({ ...st, step: 'pay', g: t.guests, name: t.name, phone: t.phone });
            await vReply(e.replyToken, `ตรวจข้อมูลครับ\n${thShort(t.date)} · ${TRIP_SLOTS[t.slot]}\n${t.guests} ท่าน · ${t.name} ${t.phone}\nยอดทริป ${baht(t.total)} · ค่าคอมของคุณ ${baht(commFor(p, t.guests))}`,
              [qrPost('✅ ยืนยันจอง', 'pay|us', 'ยืนยันจอง'), qrPost('ยกเลิก', 'cancel', 'ยกเลิก')]);
            continue;
          }
          if (pb.startsWith('pay|') && st && st.step === 'pay') {
            const payer = 'us';
            const t = tripFrom({ date: st.date, slot: st.slot, guests: st.g, name: st.name, phone: st.phone });
            await saveSt(null);
            if (t.error) { await vReply(e.replyToken, '⚠️ ' + t.error, [QR.pick]); continue; }
            const trips = await getSetting('bs_trips', []);
            if (await slotBusy(trips, t.date, t.slot)) { await vReply(e.replyToken, `❌ เสียใจครับ ${thShort(t.date)} ${TRIP_SLOTS[t.slot]} เพิ่งไม่ว่าง\nเลือกวันอื่น หรือให้ Blue Shore โทรกลับครับ`, [QR.pick, QR.call]); continue; }
            const trip = { ...t, id: newId(), source: 'partner', partner: p.id, payer, commission: commFor(p, t.guests), status: 'confirmed', paid: false, at: Date.now(), by: p.name + ' (LINE)', notified: true };
            await saveTrips([...trips, trip]);
            const money = `ยอดทริป ${baht(trip.total)} · ค่าคอมของคุณ ${baht(trip.commission)}\nรายละเอียดการชำระเงิน Blue Shore จะติดต่อกลับครับ`;
            await vReply(e.replyToken, `✅ จองและปิดคิวแล้ว\n${thShort(t.date)} · ${TRIP_SLOTS[t.slot]}\n${t.guests} ท่าน · ${t.name} ${t.phone}\n${money}\n🎁 โปรเปิดตัว: ฟรีเซ็ตอาหาร 1,000.-`, [QR.pick, QR.call]);
            await vPush(vOwnerOnly(), `✅ ปิดคิวแล้ว Blue Shore\n🤝 จองโดยพันธมิตร (ทางไลน์): ${p.name}\nวันที่: ${thShort(t.date)}\nรอบ: ${TRIP_SLOTS[t.slot]}\nจำนวน: ${t.guests} ท่าน · ยอด ${baht(t.total)}\n💵 ค่าคอมพันธมิตร ${baht(trip.commission)}\nลูกค้า: ${t.name} ${t.phone}`);
            await vPush(vTeam(), `✅ มีคิวใหม่ Blue Shore\nวันที่: ${thShort(t.date)}\nรอบ: ${TRIP_SLOTS[t.slot]}\nจำนวน: ${t.guests} ท่าน\nลูกค้า: ${t.name} ${t.phone}\nจาก: ${p.name}`);
            await announceClosed(trip, uid);
            continue;
          }
          if (isText) await menu();
        }
        return send(res, 200, { ok: true });
      }
      case 'line-link': {
        if (!need(req, res, 'owner')) return;
        const links = await getSetting('bs_line_links', []);
        if (req.method === 'GET') return send(res, 200, { links });
        const l = links.find(x => x.uid === body.uid); if (!l) return fail(res, 404, 'ไม่พบคำขอ');
        if (body.approve && l.type === 'staff') {
          const sl = (await getSetting('bs_staff_line', [])).filter(x => x.uid !== l.uid);
          sl.push({ uid: l.uid, name: l.name, staff: l.staff, phone: l.phone, at: Date.now() });
          await setSetting('bs_staff_line', sl);
          await vPush([l.uid], `✅ ผูกไลน์พนักงาน "${l.staff}" เรียบร้อย\nสรุปรอบในแชทนี้ได้เลย พิมพ์ "สรุป" หรือกดเมนู\n• สรุปเช้า 10 = น้ำมัน 10 ลิตร/เครื่อง\n• เติม 80 / เติมเต็ม\n• น้ำมัน = เช็กน้ำมันคงเหลือ`);
        } else if (body.approve) {
          const partners = await getSetting('bs_partners', []), p = partners.find(x => x.id === l.partner);
          if (!p) return fail(res, 404, 'ไม่พบพันธมิตร');
          partners.forEach(x => { x.line = (x.line || []).filter(u => u !== l.uid); });
          p.line = [...(p.line || []), l.uid].slice(-5);
          await setSetting('bs_partners', partners);
          await vPush([l.uid], `✅ ผูกไลน์กับ "${p.name}" เรียบร้อย\nพิมพ์อะไรก็ได้ (เช่น "จอง") เพื่อเปิดเมนู\n📅 เลือกวัน → เช็กคิวและกดจองได้ทันที\n📞 ให้ Blue Shore โทรกลับ`);
        }
        await setSetting('bs_line_links', links.filter(x => x.uid !== body.uid));
        return send(res, 200, { ok: true });
      }
      case 'line-unlink': {
        if (!need(req, res, 'owner')) return;
        if (body.staffUid) { await setSetting('bs_staff_line', (await getSetting('bs_staff_line', [])).filter(x => x.uid !== body.staffUid)); return send(res, 200, { ok: true }); }
        const partners = await getSetting('bs_partners', []), p = partners.find(x => x.id === body.partner);
        if (p) { p.line = []; await setSetting('bs_partners', partners); }
        return send(res, 200, { ok: true });
      }

      // ---------- Tanya activity posts (public feed + admin) ----------
      case 'posts': {
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Cache-Control', 'public, s-maxage=30');
        const list = await getSetting('tanya_posts', []);
        res.statusCode = 200; res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.end(JSON.stringify({ posts: list.filter(x => !x.hidden) }));
      }
      case 'post-upload-url': {
        if (!need(req, res)) return;
        const type = String(body.type || '');
        const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' }[type];
        if (!ext) return fail(res, 400, 'รองรับเฉพาะรูป JPG/PNG/WEBP และวิดีโอ MP4/MOV');
        if (Number(body.size) > 50 * 1024 * 1024) return fail(res, 400, 'ไฟล์ใหญ่เกิน 50 MB');
        const B = 'tanya-media';
        await db.storage.createBucket(B, { public: true }).catch(() => null);
        const path = `posts/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.${ext}`;
        const { data, error } = await db.storage.from(B).createSignedUploadUrl(path);
        if (error) return fail(res, 500, 'สร้างลิงก์อัปโหลดไม่ได้: ' + error.message);
        const pub = db.storage.from(B).getPublicUrl(path).data.publicUrl;
        return send(res, 200, { uploadUrl: data.signedUrl, publicUrl: pub, kind: type.startsWith('video') ? 'video' : 'image' });
      }
      case 'post-save': {
        const s = need(req, res); if (!s) return;
        const CATS = ['sailing', 'vela', 'snorkel', 'windsurf', 'paddle', 'fishing', 'bbq', 'bar', 'resort'];
        const clean = (v, n) => String(v || '').trim().slice(0, n);
        const media = (Array.isArray(body.media) ? body.media : []).slice(0, 12)
          .filter(m => m && /^https:\/\/[^\s"'<>]+$/.test(m.url) && ['image', 'video'].includes(m.kind)).map(m => ({ kind: m.kind, url: m.url }));
        const link = clean(body.link, 400);
        if (link && !/^https:\/\/[^\s"'<>]+$/.test(link)) return fail(res, 400, 'ลิงก์วิดีโอต้องขึ้นต้นด้วย https://');
        const post = { id: clean(body.id, 40) || crypto.randomUUID().slice(0, 8), cat: CATS.includes(body.cat) ? body.cat : 'resort',
          title: clean(body.title, 120), text: clean(body.text, 2000), media, link, by: s.n, at: new Date().toISOString() };
        if (!post.title && !post.text && !media.length && !link) return fail(res, 400, 'ใส่ข้อความ รูป หรือวิดีโออย่างน้อย 1 อย่าง');
        const list = await getSetting('tanya_posts', []);
        const i = list.findIndex(x => x.id === post.id);
        if (i >= 0) { post.at = list[i].at; list[i] = post; } else list.unshift(post);
        await setSetting('tanya_posts', list.slice(0, 200));
        return send(res, 200, { ok: true, post });
      }
      case 'post-delete': {
        if (!need(req, res)) return;
        const list = await getSetting('tanya_posts', []);
        const gone = list.find(x => x.id === body.id);
        await setSetting('tanya_posts', list.filter(x => x.id !== body.id));
        const keys = (gone?.media || []).map(m => (m.url.split('/tanya-media/')[1] || '')).filter(Boolean);
        if (keys.length) await db.storage.from('tanya-media').remove(keys).catch(() => null);
        return send(res, 200, { ok: true });
      }

      // ---------- staff ----------
      case 'staff': {
        if (!need(req, res)) return;
        const [{ data: orders }, { data: calls }, fresh, stock, markup] = await Promise.all([
          db.from('orders').select('*').order('id', { ascending: false }).limit(200), db.from('calls').select('*'), getFresh(), getStock(), getMarkup()]);
        const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
        const reservations = (await getSetting('reservations', [])).filter(r => r.date >= today).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
        // partner cost and profit are for the owner only
        const safe = (orders || []).map(o => ({ ...o, items: o.items.map(({ cost, list, ...i }) => i) }));
        return send(res, 200, { orders: safe, calls, fresh, reservations });
      }
      case 'item': {
        if (!need(req, res)) return;
        const { data: o } = await db.from('orders').select('*').eq('id', body.order).maybeSingle();
        if (!o || !o.items[body.ix] || !['new', 'ready', 'served'].includes(body.status)) return fail(res, 400, 'ไม่พบรายการ');
        o.items[body.ix].status = body.status;
        await db.from('orders').update({ items: o.items }).eq('id', o.id);
        return send(res, 200, { ok: true });
      }
      case 'fresh': {
        if (!need(req, res)) return;
        const f = await getFresh(); if (!['squid', 'fish'].includes(body.key)) return fail(res, 400, 'bad key');
        f[body.key] = !!body.on; await setSetting('fresh', f);
        return send(res, 200, { ok: true, fresh: f });
      }
      case 'pay': {
        if (!need(req, res)) return;
        const seat = body.seat, method = ['เงินสด', 'โอน', 'บัตร'].includes(body.method) ? body.method : null;
        if (!(await isSeat(seat)) || !method) return fail(res, 400, 'ข้อมูลไม่ครบ');
        const { data: os } = await db.from('orders').select('*').eq('seat', seat);
        if (!os?.length) return fail(res, 400, 'ไม่มีบิลค้าง');
        const items = os.flatMap(o => o.items);
        const total = items.reduce((a, i) => a + i.price * i.qty, 0), pc = finance(items).pay;
        await db.from('paid').insert({ seat, method, items, total, partner_cost: pc });
        await db.from('orders').delete().in('id', os.map(o => o.id));
        await db.from('calls').delete().eq('seat', seat);
        return send(res, 200, { ok: true, total });
      }

      // ---------- inventory: closing count + what can be sold tomorrow ----------
      case 'stock': {
        if (!need(req, res)) return;
        const stock = await getStock(), used = USED(), log = await getSetting('countLog', []);
        const ing = Object.fromEntries(Object.entries(MENU.ING).filter(([k]) => used.has(k)).map(([k, v]) => { const [cu, f] = countUnit(k); return [k, { name: v[0], unit: v[1], full: v[2], low: v[3], cu, f }]; }));
        return send(res, 200, { stock, ing, left: servingsLeft(stock), last: log[0] || null });
      }
      case 'count': {
        const s = need(req, res); if (!s) return;
        const stock = await getStock(), used = USED(), counts = body.counts || {};
        const diffs = [];
        for (const [k, v] of Object.entries(counts)) {
          if (!used.has(k)) continue; const n = Number(v); if (!(n >= 0) || n > 1e6) continue;
          const sys = +(+stock[k] || 0).toFixed(2); if (Math.abs(sys - n) >= 0.01) diffs.push({ k, sys, real: n });
          stock[k] = n;
        }
        await setSetting('stock', stock);
        const log = await getSetting('countLog', []);
        log.unshift({ at: Date.now(), by: s.n, n: Object.keys(counts).length, diffs }); await setSetting('countLog', log.slice(0, 60));
        const left = servingsLeft(stock).filter(x => x.left < 5);
        const short = diffs.filter(d => d.real < d.sys);
        const fmt = (k, v) => { const [cu, f] = countUnit(k); return `${+(v / f).toFixed(2)} ${cu}`; };
        await lineNotify(`📦 นับสต็อกปิดร้านแล้ว (โดย ${s.n})\n` +
          (short.length ? `ของขาดจากระบบ ${short.length} รายการ:\n${short.slice(0, 10).map(d => `- ${MENU.ING[d.k][0]}: ระบบ ${fmt(d.k, d.sys)} นับจริง ${fmt(d.k, d.real)}`).join('\n')}\n` : 'ของตรงกับระบบ ✅\n') +
          (left.length ? `พรุ่งนี้ขายได้น้อย (<5 แก้ว): ${left.map(x => `${BY[x.id].name} ${x.left}`).join(', ')}` : 'พรุ่งนี้ของพอขายทุกเมนู'));
        return send(res, 200, { ok: true, diffs: diffs.length });
      }

      // ---------- owner ----------
      case 'owner': {
        if (!need(req, res, 'owner')) return;
        const since = bkkDayStart().toISOString();
        const [{ data: paid }, { data: orders }, stock, markup, fresh, { data: users }, { data: targets }, kitdisc, boss] = await Promise.all([
          db.from('paid').select('*').gte('paid_at', since).order('id', { ascending: false }),
          db.from('orders').select('*'), getStock(), getMarkup(), getFresh(),
          db.from('users').select('phone,name,role'), db.from('line_targets').select('*').order('created_at'), getKitDisc(), getSetting('profit_targets', [])]);
        const used = new Set(MENU.M.flatMap(m => Object.keys(m.rec || {})));
        const countLog = (await getSetting('countLog', [])).slice(0, 7);
        return send(res, 200, { countLog, printerKey: SEC.printer, lineOn: !!env('LINE_CHANNEL_TOKEN'), fin: finance([...(paid || []), ...(orders || [])].flatMap(p => p.items)), paid: (paid || []).map(p => ({ ...p, fin: finance(p.items) })), orders, stock, markup, kitdisc, fresh, users, targets: (targets || []).map(t => ({ ...t, profit: boss.includes(t.user_id) })), ING: Object.fromEntries(Object.entries(MENU.ING).filter(([k]) => used.has(k))) });
      }
      case 'restock': {
        if (!need(req, res, 'owner')) return;
        const st = await getStock(), k = body.key, v = Number(body.amount);
        if (!MENU.ING[k] || !(v > 0)) return fail(res, 400, 'ข้อมูลไม่ถูกต้อง');
        st[k] = +(st[k] + v).toFixed(2); await setSetting('stock', st);
        return send(res, 200, { ok: true });
      }
      case 'setstock': {
        if (!need(req, res, 'owner')) return;
        const st = await getStock(), k = body.key, v = Number(body.value);
        if (!MENU.ING[k] || !(v >= 0)) return fail(res, 400, 'ข้อมูลไม่ถูกต้อง');
        st[k] = v; await setSetting('stock', st);
        return send(res, 200, { ok: true });
      }
      case 'markup': {
        if (!need(req, res, 'owner')) return;
        const v = Number(body.value); if (!(v >= 0 && v <= 200)) return fail(res, 400, '0–200 เท่านั้น');
        await setSetting('markup', v); return send(res, 200, { ok: true });
      }
      case 'kitdisc': {
        if (!need(req, res, 'owner')) return;
        const v = Number(body.value); if (!(v >= 0 && v <= 100)) return fail(res, 400, '0–100 เท่านั้น');
        await setSetting('kitdisc', v); return send(res, 200, { ok: true });
      }
      case 'user-save': {
        if (!need(req, res, 'owner')) return;
        const phone = String(body.phone || '').replace(/\D/g, ''), pin = String(body.pin || ''), name = String(body.name || '').slice(0, 40);
        const role = body.role === 'owner' ? 'owner' : 'staff';
        if (phone.length < 9 || !/^\d{4,8}$/.test(pin) || !name) return fail(res, 400, 'กรอกชื่อ เบอร์ และ PIN 4–8 หลัก');
        await db.from('users').upsert({ phone, name, role, pin_hash: hashPin(phone, pin, SEC.session) });
        return send(res, 200, { ok: true });
      }
      case 'user-delete': {
        const s = need(req, res, 'owner'); if (!s) return;
        const phone = String(body.phone || ''); if (phone === s.p) return fail(res, 400, 'ลบบัญชีตัวเองไม่ได้');
        await db.from('users').delete().eq('phone', phone); return send(res, 200, { ok: true });
      }
      case 'line-target': {
        if (!need(req, res, 'owner')) return;
        if (body.remove || 'profit' in body) {
          const l = (await getSetting('profit_targets', [])).filter(x => x !== body.user_id);
          if (body.profit && !body.remove) l.push(String(body.user_id));
          await setSetting('profit_targets', l);
          if (!body.remove) return send(res, 200, { ok: true });
        }
        if (body.remove) await db.from('line_targets').delete().eq('user_id', body.user_id);
        else await db.from('line_targets').update({ enabled: !!body.enabled, ...(body.name ? { name: String(body.name).slice(0, 40) } : {}) }).eq('user_id', body.user_id);
        return send(res, 200, { ok: true });
      }
      case 'line-test': {
        if (!need(req, res, 'owner')) return;
        await lineNotify('✅ ทดสอบแจ้งเตือนจาก Blue Shore Bar'); return send(res, 200, { ok: true });
      }

      // ---------- LINE webhook: anyone who adds the OA and types "แจ้งเตือน" is registered (owner must approve) ----------
      case 'line-webhook': {
        if (!lineSignatureOk(raw, req.headers['x-line-signature'])) return fail(res, 401, 'bad signature');
        const ev = (JSON.parse(raw || '{}').events) || [];
        for (const e of ev) {
          const gid = e.source?.groupId || e.source?.roomId;
          if (e.type === 'join' && gid) { await lineReply(e.replyToken, 'Blue Shore Bar เข้ากลุ่มแล้ว ✅\nพิมพ์ แจ้งเตือน ในกลุ่มนี้ เพื่อขอรับแจ้งเตือนออเดอร์'); continue; }
          const uid = gid || e.source?.userId; if (!uid) continue;
          if (e.type === 'message' && /^\s*(แจ้งเตือน|notify)\s*$/i.test(e.message?.text || '')) {
            let name = '';
            const H = { headers: { Authorization: `Bearer ${env('LINE_CHANNEL_TOKEN')}` } };
            try {
              if (e.source?.groupId) name = '👥 กลุ่ม ' + ((await (await fetch(`https://api.line.me/v2/bot/group/${gid}/summary`, H)).json()).groupName || '');
              else if (gid) name = '👥 ห้องแชท';
              else name = (await (await fetch(`https://api.line.me/v2/bot/profile/${uid}`, H)).json()).displayName || '';
            } catch {}
            const { data: ex } = await db.from('line_targets').select('user_id,enabled').eq('user_id', uid).maybeSingle();
            if (!ex) await db.from('line_targets').insert({ user_id: uid, name, enabled: false });
            await lineReply(e.replyToken, ex?.enabled ? 'คุณรับแจ้งเตือนอยู่แล้ว' : 'ส่งคำขอรับแจ้งเตือนแล้ว รอเจ้าของร้านกดอนุมัติในหน้าเจ้าของ');
          }
          else if (!gid && e.type === 'message' && e.message?.type === 'text') {
            const { data: tg } = await db.from('line_targets').select('enabled').eq('user_id', uid).maybeSingle();
            if (tg?.enabled) continue; // staff/owner chatting with the bot
            const text = String(e.message.text || '').slice(0, 1500);
            let name = '';
            try { const p = await fetch(`https://api.line.me/v2/bot/profile/${uid}`, { headers: { Authorization: `Bearer ${env('LINE_CHANNEL_TOKEN')}` } }); name = (await p.json()).displayName || ''; } catch {}
            const head = /^ติดต่อพนักงาน$/.test(text.trim()) ? '🙋 ลูกค้าขอคุยกับพนักงาน'
              : /^จอง(โต๊ะ(ดินเนอร์)?)?$/.test(text.trim()) ? '🍽️ ลูกค้ากดจองโต๊ะ (รอรายละเอียด)'
              : /วันที่|เวลา|จำนวน|จอง|โต๊ะ|คน/.test(text) ? '🍽️ ขอจองโต๊ะดินเนอร์' : '💬 ลูกค้าทัก LINE Blue Shore Bar';
            await lineNotify(`${head}\nจาก: ${name || 'ลูกค้า'}\n${text}\n\nตอบลูกค้าในแอป LINE OA หรือ chat.line.biz`);
          }
        }
        return send(res, 200, { ok: true });
      }

      // ---------- partner kitchen ----------
      case 'kitchen': {
        if (!printerOk(req)) return fail(res, 401, 'ลิงก์ไม่ถูกต้อง');
        if (req.method === 'POST' && body.printed) { await db.from('orders').update({ printed: true }).eq('id', body.printed); return send(res, 200, { ok: true }); }
        const { data } = await db.from('orders').select('*').order('id', { ascending: false }).limit(40);
        return send(res, 200, { orders: (data || []).filter(o => o.items.some(i => BY[i.id]?.dest === 'kitchen')).map(o => ({ ...o, text: kitchenText(o), items: o.items.filter(i => BY[i.id]?.dest === 'kitchen').map(i => ({ qty: i.qty, name: BY[i.id].name })) })) });
      }
      // Epson Server Direct Print (TM-m30III etc.): printer POSTs here every few seconds
      case 'epson': {
        if (!printerOk(req)) { res.statusCode = 401; return res.end(); }
        const f = new URLSearchParams(raw || '');
        res.setHeader('Content-Type', 'text/xml; charset=utf-8');
        if (f.get('ConnectionType') === 'SetResponse') {
          const x = f.get('ResponseFile') || '';
          const id = (x.match(/<printjobid>([^<]+)<\/printjobid>/) || [])[1];
          const ok = /success="true"/.test(x);
          if (id && ok) await db.from('orders').update({ printed: true }).eq('id', Number(id));
          res.statusCode = 200; return res.end('');
        }
        const j = await nextPrintJob();
        if (!j) { res.statusCode = 200; return res.end(''); }
        res.statusCode = 200;
        return res.end(`<?xml version="1.0" encoding="utf-8"?><PrintRequestInfo Version="2.00"><ePOSPrint><Parameter><devid>local_printer</devid><timeout>10000</timeout><printjobid>${j.id}</printjobid></Parameter><PrintData>${eposXml(j)}</PrintData></ePOSPrint></PrintRequestInfo>`);
      }

      // Star CloudPRNT protocol (printer polls this URL)
      case 'cloudprnt': {
        if (!printerOk(req)) { res.statusCode = 401; return res.end(); }
        if (req.method === 'POST') { const j = await nextPrintJob(); return send(res, 200, { jobReady: !!j, mediaTypes: ['text/plain'] }); }
        if (req.method === 'GET') { const j = await nextPrintJob(); res.setHeader('Content-Type', 'text/plain; charset=utf-8'); return res.end(j ? kitchenText(j) : ''); }
        if (req.method === 'DELETE') { const j = await nextPrintJob(); if (j) await db.from('orders').update({ printed: true }).eq('id', j.id); res.statusCode = 200; return res.end(); }
        res.statusCode = 405; return res.end();
      }

      // ---------- daily summary (Vercel cron) ----------
      case 'trip-exp': {
        const s = need(req, res, 'boat'); if (!s) return;
        const r = await recordExp(body.id, body, s.n); if (r.error) return fail(res, 404, r.error);
        return send(res, 200, { ok: true, trip: r.trip, fuel: r.fuel });
      }
      case 'fuel': {
        if (!need(req, res, 'boat')) return;
        const [trips, f] = await Promise.all([getSetting('bs_trips', []), getFuel()]);
        return send(res, 200, { ...fuelStatus(trips, f), price: f.price, food: f.food, log: (f.log || []).slice(-30).reverse() });
      }
      case 'fuel-save': {
        const s = need(req, res, 'boat'); if (!s) return;
        const f = await getFuel(), N = v => Math.max(0, Math.round((Number(v) || 0) * 10) / 10);
        if (body.cap1) f.cap1 = Math.min(1000, N(body.cap1));
        if (body.cap2) f.cap2 = Math.min(1000, N(body.cap2));
        if (body.price) f.price = Math.min(200, N(body.price));
        if (body.food != null && body.food !== '') f.food = Math.min(100000, N(body.food));
        if (body.fill) fuelFill(f, body.fill, body.fill2, body.cost, s.n);
        if (body.l1 != null && body.l1 !== '') f.l1 = Math.min(f.cap1, N(body.l1));
        if (body.l2 != null && body.l2 !== '') f.l2 = Math.min(f.cap2, N(body.l2));
        if (body.l1 != null || body.l2 != null) f.log = [...(f.log || []), { at: Date.now(), type: 'set', l1: f.l1, l2: f.l2, by: s.n }].slice(-200);
        await setSetting('bs_fuel', f);
        const trips = await getSetting('bs_trips', []);
        return send(res, 200, { ok: true, ...fuelStatus(trips, f), price: f.price, food: f.food });
      }
      case 'trip-summary': {
        if (env('CRON_SECRET') && req.headers.authorization !== `Bearer ${env('CRON_SECRET')}`) return fail(res, 401, 'no');
        const d = todayBkk();
        const last = await getSetting('bs_lastTripSummary', ''); if (last === d && !req.query.force) return send(res, 200, { skipped: true });
        const [trips, partners, fuel] = await Promise.all([getSetting('bs_trips', []), getSetting('bs_partners', []), getFuel()]);
        const today = trips.filter(t => t.status === 'confirmed' && t.date === d).sort((a, b) => a.slot === 'morning' ? -1 : 1);
        await setSetting('bs_lastTripSummary', d);
        if (!today.length) return send(res, 200, { ok: true, none: true });
        const pn = id => (partners.find(x => x.id === id) || {}).name || '';
        const tot = today.reduce((a, t) => a + t.total, 0), com = today.reduce((a, t) => a + (t.commission || 0), 0), g = today.reduce((a, t) => a + t.guests, 0);
        const src = t => t.partner ? `พันธมิตร ${pn(t.partner)} (ค่าคอม ${baht(t.commission)})` : t.source === 'web' ? 'หน้าเว็บ' : 'แอดมิน';
        const due = trips.filter(t => t.partner && t.status === 'confirmed' && t.date <= d && !t.paid);
        const tm = new Date(Date.parse(d) + 864e5).toISOString().slice(0, 10);
        const next = trips.filter(t => t.status === 'confirmed' && t.date === tm);
        const text = [`📊 สรุปเรือ Blue Shore ${thShort(d)}`, '',
          ...today.map(t => `• ${TRIP_SLOTS[t.slot]}\n  ${t.name} · ${t.guests} ท่าน · ${baht(t.total)}\n  จาก: ${src(t)}`), '',
          `รวม ${today.length} ทริป · ${g} ท่าน`, `ยอดทริป ${baht(tot)}`, com ? `ค่าคอมพันธมิตร ${baht(com)}` : '',
          ...(() => { const ex = today.filter(t => t.exp); if (!ex.length) return ['⚠️ ยังไม่ได้บันทึกค่าใช้จ่ายวันนี้']; const food = ex.reduce((a, t) => a + (t.exp.food || 0), 0), lit = ex.reduce((a, t) => a + (t.exp.fuel1 || 0) + (t.exp.fuel2 || 0), 0), fuelB = ex.reduce((a, t) => a + Math.round(((t.exp.fuel1 || 0) + (t.exp.fuel2 || 0)) * (t.exp.fuelPrice || fuel.price)), 0), oth = ex.reduce((a, t) => a + (t.exp.other || []).reduce((x, o) => x + o.a, 0), 0), cost = food + fuelB + oth;
            return ['', '💸 ค่าใช้จ่าย' + (ex.length < today.length ? ` (บันทึกแล้ว ${ex.length}/${today.length} รอบ)` : ''), food ? `• เซ็ตอาหาร ${baht(food)}` : '', `• น้ำมัน ${lit} ลิตร ${baht(fuelB)}`, oth ? `• อื่น ๆ ${baht(oth)}` : '', `รวมค่าใช้จ่าย ${baht(cost)}`, '', `💰 กำไรสุทธิ ${baht(tot - com - cost)}`].filter(Boolean); })(),
          '', fuelLine(fuelStatus(trips, fuel)),
          due.length ? `\n⏳ ค่าคอมรอเคลียร์ ${due.length} รายการ (${baht(due.reduce((a, t) => a + t.commission, 0))})\nhttps://www.tanyasamaesarn.com/boat/staff` : '',
          next.length ? `\n📅 พรุ่งนี้: ${next.map(t => (t.slot === 'morning' ? 'เช้า' : 'บ่าย') + ' ' + t.name + ' ' + t.guests + ' ท่าน').join(' · ')}` : ''].filter(x => x !== '').join('\n');
        await vPush(vOwnerOnly(), text);
        const unrec = today.filter(t => !t.exp).length;
        const team = [`🛥️ สรุปงานเรือ ${thShort(d)}`, ...today.map(t => `• ${TRIP_SLOTS[t.slot]} · ${t.name} · ${t.guests} ท่าน${t.exp ? ' ✅' : ''}`),
          unrec ? `📝 ยังไม่ได้สรุป ${unrec} รอบ — พิมพ์ "สรุป" ได้เลย` : '', '', fuelLine(fuelStatus(trips, fuel)),
          next.length ? `\n📅 พรุ่งนี้: ${next.map(t => (t.slot === 'morning' ? 'เช้า' : 'บ่าย') + ' ' + t.guests + ' ท่าน').join(' · ')}` : ''].filter(x => x !== '').join('\n');
        await vPush(vTeam(), team);
        return send(res, 200, { ok: true });
      }
      case 'cron': {
        if (env('CRON_SECRET') && req.headers.authorization !== `Bearer ${env('CRON_SECRET')}`) return fail(res, 401, 'no');
        const last = await getSetting('lastSummary', 0); if (Date.now() - last < 20 * 3600e3) return send(res, 200, { skipped: true });
        await setSetting('lastSummary', Date.now());
        const since = bkkDayStart(new Date(Date.now() - 3600e3)).toISOString();
        const [{ data: paid }, { data: open }, stock] = await Promise.all([db.from('paid').select('*').gte('paid_at', since), db.from('orders').select('seat'), getStock()]);
        const tot = (paid || []).reduce((a, p) => a + Number(p.total), 0), f = finance((paid || []).flatMap(p => p.items));
        const agg = {}; (paid || []).flatMap(p => p.items).forEach(i => agg[i.id] = (agg[i.id] || 0) + i.qty);
        const top = Object.entries(agg).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, q]) => `${BY[id]?.name || id} ${q}`).join(', ');
        const used = new Set(MENU.M.flatMap(m => Object.keys(m.rec || {})));
        const lows = Object.entries(MENU.ING).filter(([k, v]) => used.has(k) && stock[k] <= v[3]).map(([k, v]) => v[0]);
        const summary = `📊 สรุปยอดวันนี้\nรับเงินแล้ว ${baht(tot)} (${(paid || []).length} บิล)\n\n🍽️ ร้านอาหาร\nราคาร้าน ${baht(f.list)}\nส่วนลดที่ได้ −${baht(f.disc)}\nต้องจ่ายร้าน ${baht(f.pay)}\n\n💰 กำไรบาร์ ${baht(f.profit)}\n• ส่วนต่างอาหาร ${baht(f.foodProfit)}\n• ซาชิมิของเรา ${baht(f.own)}\n• เครื่องดื่ม ${baht(f.drinks)}\n(ยังไม่หักค่าเหล้า ของสด ค่าแรง)\n\nบิลที่ยังเปิดอยู่ ${new Set((open || []).map(o => o.seat)).size} ที่นั่ง\nขายดี: ${top || '-'}${lows.length ? '\nของใกล้หมด: ' + lows.join(', ') : ''}`;
        await lineNotify(summary, true); // sales figures: owner only
        return send(res, 200, { ok: true });
      }
      default: return fail(res, 404, 'not found');
    }
  } catch (e) {
    console.error(e);
    return fail(res, 500, 'ระบบขัดข้อง ลองใหม่อีกครั้ง');
  }
}
