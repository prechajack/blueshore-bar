// Blue Shore: LINE webhook — when the OA is invited into a group, reply in the group
// with its Group ID and send that ID to the owner, so it can be added to VELA_LINE_TO.
// Optional: VELA_LINE_SECRET (Channel secret) enables signature checking.
import crypto from 'node:crypto';
const env = k => (process.env[k] || '').trim();
const readRaw = req => new Promise((ok, bad) => {
  let d = '';
  req.on('data', c => { d += c; if (d.length > 200000) req.destroy(); });
  req.on('end', () => ok(d));
  req.on('error', bad);
});
const api = (path, body) => fetch('https://api.line.me/v2/bot/message/' + path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${(env('BLUESHORE_LINE_TOKEN') || env('VELA_LINE_TOKEN'))}` },
  body: JSON.stringify(body),
}).catch(() => null);

export default async function handler(req, res) {
  if (req.method !== 'POST') { res.statusCode = 200; return res.end('ok'); }
  const raw = await readRaw(req).catch(() => '');
  const secret = (env('BLUESHORE_LINE_SECRET') || env('VELA_LINE_SECRET'));
  if (secret) {
    const sig = crypto.createHmac('sha256', secret).update(raw).digest('base64');
    if (sig !== req.headers['x-line-signature']) { res.statusCode = 401; return res.end('bad signature'); }
  }
  let body = {};
  try { body = JSON.parse(raw || '{}'); } catch { /* ignore */ }
  const owners = (env('BLUESHORE_LINE_TO') || env('VELA_LINE_TO')).split(',').map(s => s.trim()).filter(s => s.startsWith('U'));
  for (const ev of body.events || []) {
    const gid = ev.source && (ev.source.groupId || ev.source.roomId);
    if (ev.type === 'join' && gid) {
      await api('reply', { replyToken: ev.replyToken, messages: [{ type: 'text',
        text: 'Blue Shore เข้ากลุ่มแล้ว ✅\nกลุ่มนี้จะได้รับแจ้งเตือนการจองทริปหลังแอดมินเปิดใช้งาน\nGroup ID: ' + gid }] });
      for (const u of owners) {
        await api('push', { to: u, messages: [{ type: 'text', text: 'Blue Shore ถูกเชิญเข้ากลุ่มใหม่\nGroup ID: ' + gid }] });
      }
      console.log('Blue Shore joined group', gid);
    }
  }
  res.statusCode = 200;
  res.end('ok');
}
