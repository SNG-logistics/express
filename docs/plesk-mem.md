# SNG EXPRESS | แยกโดเมนบน HostAtom Plesk
ชุดตรวจรับ 27 ธันวาคม 2026 สำหรับแอปที่มีโค้ด V2 รุ่นเดียวกับเครื่องพัฒนาแล้ว ไฟล์เป็นไฟล์เต็ม ห้ามทับรุ่นอื่นโดยไม่เทียบ diff โดยเฉพาะ src/app.js หากยังไม่มี V2 หรือขาด service ใดให้หยุดและรวมไฟล์ใน staging ก่อน

## ผังการเข้าใช้งาน
- https://sngexprees.com/ เข้าสู่ระบบพนักงานหรือ Dashboard
- https://mem.sngexprees.com/ เข้าสู่ระบบลูกค้า ใช้ /register /login /home /track /calculate /orders /quote-requests รองรับ /member/... ด้วย
- https://member.sngexprees.com/ ส่ง GET และ HEAD ไป mem ด้วย 302 คงพาธและ query ลิงก์ /track และ /member บนโดเมนหลักย้ายตาม ฟอร์มเก่าต้องเปิดใหม่ ไม่ส่ง POST หรือ OTP ข้ามโดเมน
- ใช้ MySQL และตาราง sessions ชุดเดิม คุกกี้ __Host-sng.staff และ __Host-sng.customer แยกชื่อและกุญแจลงนาม Secure HttpOnly SameSite=Lax Path=/ ไม่มี Domain ต้องล็อกอินใหม่หลังเปลี่ยนรุ่น
- หน้าเว็บเรียก API ด้วย relative URL ภายในโดเมนเดียว ห้าม proxy เติม Access-Control-Allow-Origin แบบ wildcard หรือแชร์ Cookie Domain ข้ามโฮสต์ CRM Socket.IO ใช้โดเมนพนักงานเท่านั้น
- ประวัติและสติกเกอร์ใช้บัญชี active ที่ยืนยันโทรศัพท์แล้ว ตาม legacy_customer_id หากยังไม่ผูกให้รับเฉพาะเบอร์ที่ตรงกับลูกค้าที่เปิดใช้รายเดียวและไม่ผูกกับบัญชีอื่น หากไม่พบให้ตรวจการผูกบัญชี ห้ามสร้างออเดอร์ทดแทน
- แสดงค่าขนส่งและ COD แยกกัน ยอดชำระใบเสนอราคาใช้ข้อมูล LAK ของบัญชีผู้ขอเท่านั้น หน้า Tracking สาธารณะยังใช้รหัสอ้างอิงได้ แต่ไม่แสดงชื่อ สถานที่ รายละเอียดสินค้า หรือยอดเงิน

## ตรวจรับก่อนอนุมัติ
1. แตกชุดนอกในเครื่องเท่านั้น แยก web-update.zip ออกจากคู่มือและตัวอย่าง configuration ห้ามวาง .env ใน document root ตรวจ SHA-256 ด้วย manifest.sha256 จากรากของไฟล์เว็บที่แตกแล้ว
2. สำรองไฟล์และการตั้งค่า Plesk, DNS, SSL, environment, โฟลเดอร์อัปโหลด และฐานข้อมูลทั้งชุด เก็บนอกเว็บ ทดสอบกู้คืนในระบบแยก ตรวจ DDL เดิมใน initDb ก่อน Restart ชุดนี้ไม่มี migration ใหม่ ตรวจ customer_accounts.legacy_customer_id, phone_verified_at, sessions, orders.price_amount และ payment_method
3. ใช้ localhost.env.example เฉพาะเครื่องทดสอบ ผสานค่ากับ environment เดิม ไม่คัดลอกรหัสผ่าน ตรวจ DB ให้ชี้ฐานทดสอบ เปิด MySQL แล้ว npm run dev จาก project root เปิด http://localhost:3000 และ http://mem.localhost:3000 ถ้า browser ไม่ resolve ให้กำหนด mem.localhost และ member.localhost เป็น 127.0.0.1 ในเครื่องทดสอบเท่านั้น
4. ใน source tree รัน node --test tests/unit/*.test.js แล้ว node scripts/check-local-portals.mjs เมื่อเว็บพร้อม ชุด HTTP ส่งคำขอแบบไม่ล็อกอินและ POST ที่ไม่มี CSRF ต้องถูกปฏิเสธ ทดสอบเฉพาะ loopback
5. บน staging ที่ไม่มีการเชื่อม Production และใช้ OTP sandbox ให้ทดสอบสมัคร ยืนยัน OTP เข้าระบบ ลืมรหัส ออกจากระบบ และเปิดสองบัญชี A/B ในคนละ browser ตรวจว่าประวัติ สติกเกอร์ ใบเสนอราคา ยอดชำระ อนุมัติและปฏิเสธของ A ไม่เปิดให้ B หรือผู้ไม่มีสิทธิ์ ตรวจเลข Tracking จาก QR เดิมและราคา ทดสอบ admin, owner, staff, CRM, สแกน, COD, รอบรถ และบัญชี V2 รวมยอดก่อนหลังทุกสกุล ห้ามอนุมัติหากยังไม่ครบ
6. ผลในเครื่อง 459 unit tests และ HTTP 77 กรณีผ่าน ตรวจ SQL สิทธิ์ 7 กรณีแบบ SELECT เท่านั้น ไม่มีบัญชีลูกค้าหรือใบเสนอราคาในเครื่อง จึงยังไม่ผ่านการตรวจรับ OTP และสองบัญชีจริง

## หลังได้รับอนุมัติเท่านั้น
1. จดค่า DNS เดิม ใช้ DNS ผู้ให้บริการที่ถือ zone จริง ชี้ mem และ member ไป frontend เดียวกับโดเมนหลัก ตรวจ A, AAAA และ proxy ให้ตรงกัน รักษา member ไว้สำหรับลิงก์เดิม
2. Plesk > Websites & Domains > Add Domain Alias เลือก Web service ไปแอปหลัก ปิด Redirect with HTTP 301 ไปชื่อหลัก หากแพ็กเกจไม่ให้ alias ชื่อ subdomain ให้ HostAtom ผูก vhost ทั้งสองเข้ากับ Passenger application เดิมโดยคง Host ห้ามเปิด Node หลายชุดที่รัน worker ซ้ำ
3. ออก SSL/TLS ให้ครบทั้งสามชื่อแม้แต่ชื่อเก่า บังคับ HTTPS ที่ proxy รักษา Host ต้นทาง ส่ง X-Forwarded-Proto=https จาก proxy ที่ไว้ใจได้เท่านั้น ค่า trust proxy เดิม 1 hop ต้องตรงระบบจริง ตรวจ Apache & nginx Settings ไม่ให้ nginx/Apache/CDN เสิร์ฟไฟล์ข้าม middleware โดยตรง โดยเฉพาะ uploads, private, .env และไฟล์บัญชี ใช้ document root เฉพาะ public และให้เส้นทางที่ต้องคุมสิทธิ์ผ่าน Node ไม่ cache หน้า login หรือข้อมูลส่วนบุคคล
4. หยุดรับงานระหว่างเปลี่ยนรุ่น ตรวจสำรองล่าสุด Plesk > Files อัปเดตเฉพาะเนื้อหา web-update.zip ลง Application Root เดิม ผสานค่าจาก production.env.example ใน Node.js Environment Variables ใช้ SESSION_SECRET ที่รัดกุมและ DB เดิม เก็บ PORT ที่ Passenger จัดการ ห้ามคัดลอก .env เครื่องทดสอบ ตรวจ dependency และ startup file เดิมก่อน Restart App
5. ตรวจ TLS, Host, Set-Cookie, การเข้าสู่ระบบทั้งสองฝั่ง และ redirect เก่า ตรวจ mem เส้นทาง /admin /accounting /trips /orders/new /uploads/expenses และ API ภายในต้องไม่เปิดได้ ตรวจ CRM polling และ error log ก่อนเปิดการใช้งาน

## ย้อนกลับ
หากพบข้อมูลข้ามบัญชี ให้ปิดการเข้าถึงโดเมนลูกค้าที่ proxy ทันที หากพบ redirect loop, 5xx, session หลุด หรือยอดต่าง ให้หยุดรับรายการ เก็บ log และ snapshot ล่าสุด คืนซอร์สเดิมและ environment เดิมพร้อมกัน คืนค่า vhost, DNS, proxy และ SSL ตามสำเนาเดิม Restart App แล้วทดสอบ login เดิมและกระทบยอดอีกครั้ง การย้อนโค้ดไม่ต้องลบตารางหรือเขียนทับฐานที่มีธุรกรรมใหม่ หากต้องกู้ข้อมูลให้ DBA ตรวจและกระทบยอดก่อน ห้ามทับข้อมูลเดิมอัตโนมัติ

เอกสาร Plesk
- [Domain aliases](https://docs.plesk.com/en/customer-documentation/domains/domains-and-dns/adding-domain-aliases/)
- [Apache และ nginx](https://docs.plesk.com/en/administrator-documentation/website-management/web-servers/apache-and-nginx-webservers/apache-and-nginx-settings/)
