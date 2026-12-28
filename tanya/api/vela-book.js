// Blue Shore Private Trips: รับคำขอจองจากหน้า /vela แล้วส่งแจ้งเตือนเข้า LINE ของเจ้าของ
// ต้องตั้งค่าใน Vercel → Settings → Environment Variables
//   VELA_LINE_TOKEN = Channel access token ของ LINE OA @770nmsyh (Messaging API)
//   VELA_LINE_TO    = User ID ของเจ้าของ (ขึ้นต้นด้วย U...) ใส่หลายคนคั่นด้วยจุลภาค
const env = k => (process.env[k] || '').trim();
const send = (res, code, obj) => {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
};
const readRaw = req => new Promise((ok, bad) => {
  let d = '';
  req.on('data', c => { d += c; if (d.length > 8000) req.destroy(); });
  req.on('end', () => ok(d));
  req.on('error', bad);
});
const clip = (v, n) => String(v ?? '').replace(/[\u0000-\u0009\u000B-\u001F]/g, '').trim().slice(0, n);

const SLOTS = { morning: 'รอบเช้า 08:00–13:00', sunset: 'รอบบ่าย 13:30–18:30' };

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'POST only' });
  let b;
  try { b = typeof req.body === 'object' && req.body ? req.body : JSON.parse(await readRaw(req) || '{}'); }
  catch { return send(res, 400, { error: 'ข้อมูลไม่ถูกต้อง' }); }
  if (b.website) return send(res, 200, { ok: true }); // กันบอท

  const name = clip(b.name, 60), phone = clip(b.phone, 20).replace(/[^\d+]/g, ''), lineId = clip(b.lineId, 40);
  const note = clip(b.note, 300), date = clip(b.date, 10), slot = SLOTS[b.slot];
  const g = Math.round(Number(b.guests));
  const sy = b.resort && b.stay && typeof b.stay === 'object' ? b.stay : null;
  const isD = v => /^\d{4}-\d{2}-\d{2}$/.test(v);
  const stay = sy ? { room: clip(sy.room, 80), name: clip(sy.name, 60), checkin: clip(sy.checkin, 10), checkout: clip(sy.checkout, 10) } : null;
  if (b.resort && (!stay || !stay.room || !stay.name || !isD(stay.checkin) || !isD(stay.checkout))) return send(res, 400, { error: 'กรุณากรอกข้อมูลห้องพักที่ธันย่าให้ครบ' });
  if (!name || phone.length < 9) return send(res, 400, { error: 'กรุณากรอกชื่อและเบอร์โทร' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return send(res, 400, { error: 'กรุณาเลือกวันที่เดินทาง' });
  if (!slot) return send(res, 400, { error: 'กรุณาเลือกรอบ' });
  if (!(g >= 1 && g <= 12)) return send(res, 400, { error: 'จำนวนผู้เดินทาง 1–12 ท่าน' });

  // คิดราคาที่เซิร์ฟเวอร์เอง ไม่เชื่อตัวเลขจากหน้าเว็บ
  const extra = Math.max(0, g - 8), total = 8900 + extra * 899, deposit = Math.round(total / 2);
  const baht = n => n.toLocaleString('en-US') + '.-';
  const [y, m, d] = date.split('-').map(Number);
  const thDate = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('th-TH', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const now = new Date().toLocaleString('th-TH', { timeZone: 'Asia/Bangkok', dateStyle: 'short', timeStyle: 'short' });

  let text = [
    '🛥️ คำขอจองใหม่ Blue Shore',
    `วันที่: ${thDate}`,
    `รอบ: ${slot}`,
    `จำนวน: ${g} ท่าน${extra ? ` (ท่านเพิ่ม ${extra})` : ''}`,
    `ยอดรวม: ${baht(total)} | มัดจำ ${baht(deposit)}`,
    '',
    `ชื่อ: ${name}`,
    `โทร: ${phone}`,
    lineId ? `LINE ID: ${lineId}` : null,
    '🎁 โปรเปิดตัว: ฟรีเซ็ตอาหาร 1,000.-',
    b.resort ? '🏝️ แขก Tanya Seaview (+ วอยเชอร์ Blue Shore Bar 500.-)' : null,
    stay ? `ห้องพัก: ${stay.room}` : null,
    stay ? `ชื่อที่จองห้อง: ${stay.name}` : null,
    stay ? `เข้าพัก: ${stay.checkin} ถึง ${stay.checkout}` : null,
    note ? `หมายเหตุ: ${note}` : null,
    '',
    `ส่งเมื่อ ${now}`,
  ].filter(x => x !== null).join('\n');

  // บันทึกคิว (รอแอดมินยืนยัน) และเช็กว่ารอบเต็มหรือยัง
  let ref = '';
  try {
    const q = await fetch('https://blueshore-bar.vercel.app/api/trip-request', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date, slot: b.slot, guests: g, name, phone, lineId, note, stay, ref: clip(b.ref, 20) }) });
    const qj = await q.json().catch(() => ({}));
    if (q.status === 409) return send(res, 409, { error: qj.error || 'รอบนี้เต็มแล้ว' });
    if (q.ok) ref = qj.id || '';
    if (ref && b.ref) {
      const tg = await fetch('https://blueshore-bar.vercel.app/api/trip-get?id=' + ref).then(r => r.json()).catch(() => ({}));
      if (tg.partnerName) text += `\n\n🔗 มาจากลิงก์พันธมิตร: ${tg.partnerName}\n💵 ค่าคอม ${baht(tg.trip.commission)}`;
    }
  } catch (e) { console.error('trip-request failed', e); }
  if (ref) text += `\n\n⏳ รอยืนยัน: https://blueshore-bar.vercel.app/trips`;
  const token = (env('BLUESHORE_LINE_TOKEN') || env('VELA_LINE_TOKEN'));
  // กลุ่มไลน์ Blue Shore (ได้จาก webhook ตอนเชิญบอทเข้ากลุ่ม)
  const GROUP = (env('BLUESHORE_LINE_GROUP') || env('VELA_LINE_GROUP')) || 'C765a85e6835dbd5785e18c85e099cada';
  const owners = (env('BLUESHORE_LINE_TO') || env('VELA_LINE_TO')).split(',').map(s => s.trim()).filter(Boolean);
  const teamText = ['🛥️ มีคำขอจองใหม่ (รอยืนยัน)', `วันที่: ${thDate}`, `รอบ: ${slot}`, `จำนวน: ${g} ท่าน`, `ลูกค้า: ${name} ${phone}`, stay ? `แขกธันย่า ห้อง ${stay.room}` : null, note ? `หมายเหตุ: ${note}` : null].filter(Boolean).join('\n');
  const to = [...new Set([...owners, GROUP])];
  if (!token || !to.length) {
    console.error('Blue Shore: missing VELA_LINE_TOKEN or VELA_LINE_TO');
    return send(res, 503, { error: 'ระบบแจ้งเตือนยังไม่ได้ตั้งค่า' });
  }
  const results = await Promise.all(to.map(id => fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ to: id, messages: [{ type: 'text', text: id === GROUP && !owners.includes(id) ? teamText : text }] }),
  }).then(r => r.ok ? null : r.text().then(t => `${r.status} ${t}`)).catch(e => String(e))));
  const errs = results.filter(Boolean);
  if (errs.length === to.length) {
    console.error('Blue Shore LINE push failed:', errs);
    return send(res, 502, { error: 'ส่งแจ้งเตือนไม่สำเร็จ' });
  }
  return send(res, 200, { ok: true, total, deposit });
}
