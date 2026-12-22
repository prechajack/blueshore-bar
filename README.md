# Blue Shore Bar — ระบบสั่งอาหารผ่าน QR

| หน้า | ใครใช้ | ลิงก์ |
| --- | --- | --- |
| สั่งอาหาร | ลูกค้า (สแกน QR ที่โต๊ะ) | `/?t=L3` |
| ออเดอร์ | พนักงาน + เจ้าของ (เข้าด้วยเบอร์ + PIN) | `/staff` |
| คู่มือ | พนักงาน | `/manual` |
| เจ้าของ | เจ้าของเท่านั้น: ยอดขาย สต็อก พนักงาน LINE QR | `/owner` |
| ครัวพันธมิตร | แท็บเล็ต/คอมที่ร้านพันธมิตร | ลิงก์ในหน้าเจ้าของ |

## ค่าที่ต้องใส่ใน Vercel (Settings → Environment Variables)

| ชื่อ | เอามาจากไหน |
| --- | --- |
| `SUPABASE_URL` | Supabase → Project Settings → Data API → Project URL |
| `SUPABASE_SERVICE_KEY` | Supabase → Project Settings → API Keys → `service_role` (secret) |
| `OWNER_PHONE` | เบอร์เจ้าของ ใช้เข้าระบบครั้งแรก |
| `OWNER_PIN` | PIN 4–8 หลักของเจ้าของ ใช้เข้าระบบครั้งแรก |
| `LINE_CHANNEL_TOKEN` | LINE Developers → Messaging API → Channel access token (long-lived) |
| `LINE_CHANNEL_SECRET` | LINE Developers → Basic settings → Channel secret |

รหัสภายในอื่นๆ (session, ลิงก์ครัว) ระบบสร้างเองและเก็บในฐานข้อมูล ลิงก์หน้าครัวดูได้ในหน้าเจ้าของ

## ติดตั้งครั้งแรก

1. Supabase → SQL Editor → วางไฟล์ `supabase/schema.sql` → Run
2. Vercel → Add New Project → Import repo นี้ → ใส่ค่าทั้งหมดด้านบน → Deploy
3. LINE Developers → Messaging API → Webhook URL = `https://<เว็บ>/api/line-webhook` → เปิด Use webhook
4. เข้า `/staff` ด้วย `OWNER_PHONE` + `OWNER_PIN` → ไปหน้าเจ้าของ → เพิ่มพนักงาน → สร้าง QR แล้วปริ้น

## แจ้งเตือน LINE

คนที่อยากรับแจ้งเตือนเพิ่มเพื่อน LINE OA ของร้าน แล้วพิมพ์ว่า `แจ้งเตือน` → เจ้าของกดอนุมัติในหน้าเจ้าของ
แจ้งเตือนที่ส่ง: ออเดอร์ใหม่, เรียกเช็กบิล, ของใกล้หมด, สรุปยอดทุกวัน 23:30 น.
LINE OA แพ็กเกจฟรีส่งได้จำนวนจำกัดต่อเดือน ดูโควตาใน LINE Official Account Manager

## เครื่องปริ้นครัวพันธมิตร

- **วิธีง่าย:** เปิด `/kitchen?key=...` บนแท็บเล็ตหรือคอมที่ต่อเครื่องปริ้นสลิป แล้วติ๊ก "ปริ้นอัตโนมัติ"
  (ถ้าใช้คอม Windows ให้เปิด Chrome แบบ `--kiosk-printing` ปริ้นจะออกเองโดยไม่ถามทุกครั้ง)
- **Epson TM-m30III (ไม่ต้องมีคอม):** หน้าตั้งค่าเครื่อง → Server Direct Print → ใส่ URL จากหน้าเจ้าของ (`/api/epson?key=...`) รอบดึงงาน 5 วินาที
- **Star CloudPRNT:** ตั้ง URL ในเครื่องปริ้นเป็น `https://<เว็บ>/api/cloudprnt?key=...` (ต้องทดสอบกับเครื่องจริง)

## หน้าจองเรือ VELA (`/vela`)

คำขอจองจากหน้า `/vela` ส่งแจ้งเตือนเข้า LINE ผ่าน `api/vela-book.js` ใช้ LINE OA ของ VELA (@770nmsyh) แยกจากของบาร์

| ชื่อ | เอามาจากไหน |
| --- | --- |
| `VELA_LINE_TOKEN` | LINE Developers → ช่อง Messaging API ของ VELA → Channel access token (long-lived) |
| `VELA_LINE_TO` | LINE Developers → ช่องเดียวกัน → Basic settings → Your user ID (ขึ้นต้นด้วย U) หลายคนคั่นด้วย , |

ตั้งค่าแล้วต้องกด Redeploy หนึ่งครั้ง ถ้ายังไม่ได้ตั้งค่า หน้าเว็บจะให้ลูกค้าส่งรายละเอียดทาง LINE แชทแทน
