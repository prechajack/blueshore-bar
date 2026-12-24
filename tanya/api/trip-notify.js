// Blue Shore: send a LINE alert (owner + group) for a booking just made by a partner or admin.
// The trip is read back from the queue API, so only real, freshly created bookings can be announced.
const env = k => (process.env[k] || '').trim();
const SLOTS = { morning: 'รอบเช้า 08:00–13:00', sunset: 'รอบบ่าย 13:30–18:30' };
const baht = n => Number(n || 0).toLocaleString('en-US') + '.-';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  const done = (c, o) => { res.statusCode = c; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
  const id = String((req.query && req.query.id) || '').replace(/[^a-z0-9]/g, '').slice(0, 30);
  if (!id) return done(400, { error: 'no id' });

  const r = await fetch('https://blueshore-bar.vercel.app/api/trip-get?mark=1&id=' + id).catch(() => null);
  if (!r || !r.ok) return done(404, { error: 'not found' });
  const { trip: t, partnerName } = await r.json();
  if (t.notified) return done(200, { ok: true });

  const [y, m, d] = t.date.split('-').map(Number);
  const thDate = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('th-TH', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  const extra = Math.max(0, t.guests - 8);
  const who = t.source === 'partner' ? `🤝 จองโดยพันธมิตร: ${partnerName}` : `🧑‍💼 แอดมินลงคิว${partnerName ? ` (พันธมิตร: ${partnerName})` : ''}`;
  const money = t.partner ? `💵 ค่าคอมพันธมิตร ${baht(t.commission)}` : '';
  const text = [
    '✅ ปิดคิวแล้ว Blue Shore', who,
    `วันที่: ${thDate}`, `รอบ: ${SLOTS[t.slot] || t.slot}`,
    `จำนวน: ${t.guests} ท่าน${extra ? ` (ท่านเพิ่ม ${extra})` : ''}`, `ยอดรวม: ${baht(t.total)}`, money, '',
    `ลูกค้า: ${t.name}`, `โทร: ${t.phone}`, t.note ? `หมายเหตุ: ${t.note}` : '',
    '🎁 โปรเปิดตัว: ฟรีเซ็ตอาหาร 1,000.-',
  ].filter(Boolean).join('\n');

  const token = (env('BLUESHORE_LINE_TOKEN') || env('VELA_LINE_TOKEN'));
  const GROUP = (env('BLUESHORE_LINE_GROUP') || env('VELA_LINE_GROUP')) || 'C765a85e6835dbd5785e18c85e099cada';
  const owners = (env('BLUESHORE_LINE_TO') || env('VELA_LINE_TO')).split(',').map(s => s.trim()).filter(Boolean);
  const to = [...new Set([...owners, GROUP])];
  const teamText = ['✅ มีคิวใหม่ Blue Shore', `วันที่: ${thDate}`, `รอบ: ${SLOTS[t.slot] || t.slot}`, `จำนวน: ${t.guests} ท่าน`, `ลูกค้า: ${t.name} ${t.phone}`, partnerName ? `จาก: ${partnerName}` : '', t.note ? `หมายเหตุ: ${t.note}` : ''].filter(Boolean).join('\n');
  if (!token) return done(503, { error: 'no token' });
  await Promise.all(to.map(x => fetch('https://api.line.me/v2/bot/message/push', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ to: x, messages: [{ type: 'text', text: x === GROUP && !owners.includes(x) ? teamText : text }] }),
  }).catch(() => null)));
  return done(200, { ok: true });
}
