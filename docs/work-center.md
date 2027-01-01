# ศูนย์รับงาน JAOTHUI · #JT-WORK-CENTER-3

สถานะเริ่มต้นปิดทุกส่วน Pilot ยังไม่ได้กำหนดวัน ชุดนี้รับคำขอและช่วยวิเคราะห์ให้เจ้าของตัดสินใจ ตรวจงานประจำกะที่กำหนดไว้ได้ การแก้โค้ด การ merge และการ deploy ของงานที่เข้ามายังต้องให้ผู้ดูแลดำเนินการ

## ทีมและเจ้าของ

- หลังเข้าระบบ Dashboard ตามปกติ ทีมแจ้งงานที่ /dashboard/jobs/new หรือดูงานที่ /dashboard/jobs ระบุเรื่อง ประเภท ระบบ รายละเอียด รูปไม่เกิน 3 รูป และความด่วน ใช้เลข JT ที่ได้รับหลังฐานข้อมูลตอบรับเมื่อต้องติดตาม
- บัญชีทีมใช้ร่วมกัน จึงเห็นชื่อเรื่องและสถานะของงานทีม ใส่ข้อมูลส่วนตัวในชื่อไม่ได้ในเชิงนโยบาย โปรดปิดบังข้อมูลสำคัญก่อนส่งภาพหรือข้อความ ตัวช่วยวิเคราะห์จะได้รับเฉพาะข้อความที่ผ่านการกรองเบื้องต้น ผู้ใช้ทั่วไปดูรูป รายละเอียดยาว รายงาน และการตัดสินใจของเจ้าของไม่ได้
- คุณนนท์กด “สำหรับเจ้าของ” ที่หน้าแรก ยืนยันตัวตนส่วนตัวเพื่อดูงานรับเข้า สิ่งที่รอเคาะ งานส่งมอบ และรายงานกะ อ่านกระดิ่งแล้วรายการรอตัดสินใจยังอยู่ ตรวจขอบเขตก่อนอนุมัติ ถ้าข้อมูลใหม่เข้ามาระหว่างเปิดหน้า ให้โหลดงานใหม่ก่อนยืนยัน
- ตรวจฟีดทุก 30 วินาทีขณะเปิดใช้งาน และเมื่อกลับเข้าแท็บหรือกลับมาออนไลน์ ช่วงปิดหน้าประวัติยังอยู่ในฐานข้อมูล
- งานด่วนจะมีสิทธิ์เข้าตรวจกลางวันระหว่างสามกะเมื่อเปิดไว้ งานทั่วไปของทีมรอครบ 30 นาทีหรือคิวมีสองงาน ทีมกลางคืนรับเฉพาะงานเจ้าของและ Oracle งานที่รับเข้าไม่เท่ากับลงมือแก้แล้ว งานที่ผ่านการวิเคราะห์ยังต้องให้คนตรวจ การอนุมัติข้อเสนอวิเคราะห์ไม่ให้สิทธิ์เปลี่ยน production

## เช็กลิสต์ก่อนเปิดจริง

1. ตรวจ migration จาก repo jaothui-frontend เฉพาะ 20270101000100_work_center 20270101000200_work_center_limits และ 20270101000300_work_center_evidence ตามลำดับ ทวน pending migrations อื่นก่อนแยกปล่อย ใช้ schema work_center ส่วนตัว ตรวจ RLS และสิทธิ์แอปฝั่ง server เท่านั้น ห้ามเพิ่ม schema นี้ใน REST สาธารณะ ไม่มีการเขียนตารางควายหรืองานแข่ง
2. โหมดใช้งานฐานเดิมตั้ง WORK_CENTER_EVIDENCE=database เก็บ WebP ส่วนตัวใน work_center.evidence จำกัดไฟล์ละ 2 MiB และรวม 100 MiB ตรวจสิทธิ์เจ้าของก่อนส่งภาพในคำตอบที่ห้าม cache ห้ามลบหลักฐานอัตโนมัติ เมื่อใช้รหัสส่วนตัวให้ตั้ง WORK_CENTER_OWNER_UUID และ WORK_CENTER_OWNER_CODE_HASH เป็น SHA-256 ของรหัสสุ่ม 256 บิต แยกจากรหัสทีม เก็บต้นฉบับในพื้นที่ส่วนตัวของเจ้าของเท่านั้น หากยังไม่เปิดโหมดเจ้าของให้เว้นตัวแปรทั้งสองไว้ เปิดรับงานทีมแยกได้
   สำหรับโหมดทางเลือกที่ใช้บริการภายนอก ใช้ Supabase Auth บัญชีเจ้าของคนเดียวที่ยืนยันอีเมลแล้ว และ bucket ส่วนตัว jt-work-evidence ตั้งสิทธิ์เฉพาะสร้างไฟล์และอ่านเพื่อออกลิงก์ ห้ามเปิด public ทวนการจำกัดขนาดและนโยบายเก็บไฟล์ที่ไม่ได้ส่งงานก่อนใช้งานจริง
3. โหมดบริการภายนอกใช้ WORK_CENTER_SUPABASE_URL, WORK_CENTER_ANON_KEY, WORK_CENTER_OWNER_UUID, WORK_CENTER_STORAGE_TOKEN, WORK_CENTER_SIGNING_KEY และ WORK_CENTER_ORIGINS (origin ที่เชื่อถือ คั่นด้วยจุลภาค ต้องตรง host ที่เข้าใช้งาน) ใช้กุญแจยาวสุ่มคนละค่าอย่างน้อย 32 ตัวอักษร แยกจากบัญชีทีม สิทธิ์อ่าน 30 นาที ตัดสินใจภายใน 10 นาทีหลังล็อกอิน รูปแนบเปิดผ่าน URL อายุ 90 วินาที
4. ทุกโหมดต้องมี WORK_CENTER_ORIGINS และ WORK_CENTER_SIGNING_KEY เฉพาะงาน แยกสวิตช์ NEXT_PUBLIC_WORK_CENTER=1 ตอน build สำหรับ UI และ WORK_CENTER_ENABLED=1 สำหรับ API เปิด WORK_CENTER_INTAKE=1 เพื่อรับงาน เปิด WORK_CENTER_DECISIONS=1 เมื่อตรวจสิทธิ์เจ้าของผ่าน ระบบอื่นปิดได้แยกกัน หากเกิดเหตุให้หยุด dispatch แล้วตรวจ lease และ journal ก่อนเสมอ เก็บประวัติเดิม
5. ตัวฝากงานผ่านแชตใช้ scripts/work-center/delegate.mjs รับ JSON จาก stdin หลังยืนยันผู้มอบหมายในเครื่องมือฝั่งเจ้าของ ใช้ WORK_CENTER_ORIGIN กับ WORK_CENTER_INBOX_TOKEN ที่ตรงกับ WORK_CENTER_OWNER_INBOX_TOKEN หรือ WORK_CENTER_ORACLE_INBOX_TOKEN ฝั่ง server แยกคนละค่า ไม่มีการอ่านข้อความแชตอัตโนมัติ โครงสร้างตาม Intake ใน src/work-center/types.ts ใช้ UUID เดิมกับข้อมูลเดิมเมื่อไม่แน่ใจผล ไม่รับรูปทาง CLI
6. เปิด WORK_CENTER_DISPATCH=1 เฉพาะเมื่อเจ้าของอนุมัติกะจริง ตรวจ WORK_CENTER_START และ WORK_CENTER_WORKER_TOKEN ให้ตรง worker อ่าน [คู่มือทีมกลางคืน](work-center-worker.md) ก่อนเปิด ตรวจเครื่องตื่น อินเทอร์เน็ต การยืนยันตัวตน โควตา และการปิดกะครั้งสุดท้าย สามคืนตามปฏิทินไทย ไม่ต่อคืนชดเชย

## การทดสอบแยกจากข้อมูลจริง

ใช้ Node 22, PostgreSQL แบบ Unix socket ใน .tmp/jtwc3 ที่จำกัดสิทธิ์ 0700, port 55438, user wcdev และ DB เปล่า spec สำหรับ Jest, jobs4 สำหรับเว็บ, jobs5 สำหรับสามกะ ลงสาม migration ที่ระบุในแต่ละฐาน ใช้เครื่องทดสอบที่ไม่มี production env ตั้ง DATABASE_URL และ WORK_CENTER_TEST_DATABASE_URL เฉพาะฐานแยก ใช้ URL รูปแบบ postgresql://wcdev@localhost:55438/spec?host=ABSOLUTE_SOCKET_DIRECTORY

- npm run lint, npx tsc --noEmit, npm run build, npm test -- --runInBand, npm run test:news-admin-env และ npm run test:news-admin-ui ตัวทดสอบ store.infra ล้างเฉพาะตารางทดสอบใน spec ทุกเคส
- npm ci --ignore-scripts --prefix scripts/work-center/notify แล้ว node --test scripts/work-center/*.check.mjs และ node scripts/work-center/simulate.mjs
- ตั้ง WORK_CENTER_SANDBOX=local สำหรับชุด sandbox เท่านั้น เรียก node scripts/work-center/sandbox/shifts.mjs เพื่อเดินคิวบน jobs5 แบบสามคืน มีการจำลองเวลาของตัวรับงานและใช้เวลาจริงใน DB
- เว็บต้อง build ด้วย NEXT_PUBLIC_WORK_CENTER=1 ก่อน รัน node scripts/work-center/sandbox/serve.cjs ผูกเฉพาะ loopback 3312 และ 3313 ใช้รหัสส่วนตัวจำลองและทดสอบรูปในฐานทดสอบ ตั้ง PLAYWRIGHT_CORE_PATH เป็นตำแหน่งแพ็กเกจ playwright-core ที่ติดตั้งในเครื่อง และ WORK_CENTER_SCREENSHOTS เป็น directory เก็บผลลงท้ายด้วย / แล้วเรียก node scripts/work-center/sandbox/browser.mjs ใช้ Chrome ในเครื่อง หลีกเลี่ยงช่วง 02.30–03.00 น. ที่ API หยุดรับงาน ทดสอบด้วยฐานเปล่าใหม่ในแต่ละรอบ ปิดตัวจำลองและฐานทดสอบหลังจบ
- การซ้อม release ใช้ Git refs ในพื้นที่ทดสอบ ไม่มี remote ทดสอบเฉพาะลำดับตรวจ การหยุดเมื่อพบความเสี่ยง และการกลับไปแสดงรุ่นเดิม การยืนยันบน GitHub หรือ Vercel ต้องทำแยกภายหลัง
