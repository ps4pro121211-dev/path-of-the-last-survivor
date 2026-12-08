# HANDOFF — คู่มือส่งต่องานให้ผู้ช่วย (Claude) คนถัดไป

> อ่านไฟล์นี้ก่อนเริ่มงานทุกครั้ง · เวอร์ชันปัจจุบัน **2026.12.07-l** (APP_VERSION ใน `apps-script/Core.gs` = UI_VERSION ใน `apps-script/Index.html`)
> repo นี้เป็น **PUBLIC** — ข้อมูลลับ (ID ชีตจริง, ชื่อพนักงาน, ไฟล์ระบบเพลท) อยู่ในไฟล์ "บันทึกส่วนตัว" ที่ผู้ใช้ส่งให้แยก ห้าม commit

## 1. ระบบนี้คืออะไร
เว็บแอปติดตาม/วางแผนงานพิมพ์ของโรงพิมพ์ (ภาษาไทยทั้งหมด): PPC นำเข้างาน (PDF ใบสั่ง หรือจากชีตแผนผลิต) → วางขั้นตอนผลิตต่อแผนก → แต่ละแผนกล็อกอินดูคิว รับงาน บันทึกยอดดี/เสีย/ยก ปิดงานส่งต่อ → PPC ดูภาพรวม, ตรวจแผน, พิมพ์ใบงานรายวัน, ภาระงานรายวันต่อแผนก
ผู้ใช้ทดสอบบน **มือถือ** เป็นหลัก → ทุกหน้าต้องใช้ได้ที่กว้าง 390px โดยไม่มีสกรอลล์แนวนอน

## 2. สถาปัตยกรรม (ตรรกะเดียว ใช้ได้ 3 แบบ)
| ไฟล์ | หน้าที่ |
|---|---|
| `apps-script/Core.gs` | **ตรรกะทั้งหมด** `createCore(store)` → `api.*` (ไม่มีโค้ดผูกแพลตฟอร์ม) |
| `apps-script/Code.gs` | ตัวเชื่อม Apps Script: SheetStore (Google Sheets), `api(method,args)` + `WRITE_METHODS` ใต้ LockService, login lockout (CacheService), `setup`, `setupServerBridge` |
| `apps-script/Index.html` | UI ทั้งหมด (SPA ไฟล์เดียว, hash routes `#/...`, ฟอนต์ไอคอนฝังในไฟล์) |
| `server/server.js` | เซิร์ฟเวอร์ Node บน Windows ของโรงงาน: เก็บ SQLite, `POST /api {method,args}` (ทำใน transaction), เสิร์ฟ Index.html, ไฟล์ PDF `/files/`, ระบบเพลท `/plate/`, ซิงก์กับ Google Sheets ผ่าน bridge |
| `server/*.bat`, `port.js`, `netfix.js`, `plate-setup.js`, `http-helper.js` | ติดตั้ง/รัน/แก้เครือข่ายบน Windows (ดู `server/README-WINDOWS.md`) |
| `tools/build-demo.js` | สร้าง `docs/index.html` = โหมดทดลองเก็บข้อมูลใน localStorage |
| `tools/test.js`, `tools/test-server.js` | ชุดทดสอบ (ต้องผ่านทั้งหมดก่อน commit) |

3 โหมดการใช้งาน: (1) Apps Script + Google Sheets (2) เดโม `docs/index.html` (localStorage) (3) เซิร์ฟเวอร์ Windows (`server/`) — ตัวที่โรงงานใช้จริง
- Store interface: `read/insert/update/remove/replaceAll/uuid/hash/saveFile/readExternal/getSecret` · SheetStore เพิ่มคอลัมน์ตาม SCHEMA ให้อัตโนมัติ · Node store เก็บแถวเป็น JSON ใน SQLite กรองตาม SCHEMA
- เมธอดที่ขึ้นต้น `_` เรียกจากภายนอกไม่ได้ · เมธอดที่เขียนข้อมูลต้องอยู่ใน `WRITE_METHODS` (Code.gs)
- Gemini API key เก็บฝั่งเซิร์ฟเวอร์ (`store.getSecret('GEMINI_API_KEY')`) ห้ามส่งไป client

## 3. โครงสร้างข้อมูล (SCHEMA ใน Core.gs)
Users, Sessions, Departments (+division, headcount, phase, langs, waitPaper), Jobs, Steps (+items JSON, planStart/planEnd/planHrs), Logs, Settings(key,value), Machines, Staff
- `Steps.items` = รายการย่อย JSON (ยกพิมพ์/กรอบเพลท) มี ps/pe/hrs ที่นำเข้าจากชีตแผน (PLAN_ITEM_KEYS) — **มีลำดับความสำคัญเหนือ** planStart/planEnd/planHrs ของขั้นตอน
- ตารางเพิ่ม (2026.12.07-k): Holidays, QcRounds, Rework (เลขเอกสาร RW-yymm-###), Deliveries, Downtime, FileDue, PlanHist (ประวัติก่อนจัดคิวอัตโนมัติ 5 รอบ) · Steps +planAuto/colorAppt/colorNote · Jobs +archived/storeLoc
- เพิ่ม (2026.12.07-l): **SimSaved** (simId,name,data,info,by,at — ผลจำลองที่บันทึก เก็บล่าสุด 200) · **Deliveries** +slot/addr/hrs(ค่าเริ่ม 1)/fk/fkAt (fk = งานฝากรอเรียก) · OPTION_DEFAULTS +truckHrs/dlSlots/dlPlaces · ตัด `setJobProgress` และหน้า `#/progress` (ขยับขั้นงานผลิต) ออกแล้ว
- ค่าตั้งใหม่อยู่ใน `OPTION_DEFAULTS` (จัดคิว/รถ/อีเมล/คลังงาน) บันทึกผ่าน `saveOptions` · ค่า `mail*` ซ่อนจากผู้ที่ไม่ใช่ admin
- Settings ที่สำคัญ: `plateUrl`, `factorySheetId` (ซ่อนจากผู้ที่ไม่ใช่ admin), ค่าตั้ง AI

## 4. ความสามารถ (สรุปตามลำดับที่ทำ)
- อ่าน PDF ใบสั่ง (+ AI Gemini ช่วยอ่าน/แชต), วางลำดับขั้นตอน (เลขเดียวกัน = ทำพร้อมกัน), คิวแผนก 4 แท็บ, บันทึกยอดสะสม, ภาพรวม/มอนิเตอร์ (จอ TV), ผู้ใช้ลงทะเบียน→admin อนุมัติ
- นำเข้างาน/เครื่องจักร/พนักงานจากชีตแผนผลิตของโรงงาน (`importPlanJobs`, `importFactory`)
- แผนกเพลท: คิดกรอบตามยก, ลักษณะการพิมพ์/สีหน้าหลัง
- ตรวจแผน (`planCheck`) พิมพ์ได้ 1/3/7/กำหนดวัน, ภาษาไทย/อังกฤษ/พม่าต่อแผนก
- ใบงานรายวัน (1 หน้า/เครื่อง/วัน) ทุกแผนก
- สถานะกระดาษหลังจัดซื้อ (`s.paper`), แผนกที่ต้องรอกระดาษ (`waitPaper`), ตัดรอจัดซื้อ+เพลท
- **ระบบเพลท** (หน้าเว็บแยกของแผนกเพลท) ฝังอยู่ในแอปที่ `#/plate` (iframe) · Node เสิร์ฟที่ `/plate/` + พอร์ตเดิม `platePort` · API `/api/ping`, `/api/data?key=&token=` · ข้อมูลที่ `DATA/plate/data` สำรองรายวันเก็บ 60 วัน · ไฟล์ `plate/index.html` **ไม่อยู่ใน git** (มี URL ภายใน) ส่งเฉพาะใน zip
- **วันที่ผลิตต่อขั้นตอน** (planStart/planEnd/planHrs) แสดงใน ใบงานรายวัน/ตรวจแผน/การ์ดบอร์ด/หน้างาน · ตัวแก้ไขแสดงแถบ "ภาระ 14 วัน" ของแผนก (คลิกเลือกวัน)
- แท็บ **ภาระงานรายวัน** `#/deptload` (แผนก × วัน, สีเขียว/เหลือง/แดงตามกำลังผลิต)
- **ติ๊กจบงาน** ในตารางขั้นตอนการผลิต (คอลัมน์ขวา ใต้ปุ่มข้าม) — ยืนยันก่อน → completeStep/reopenStep
- ความปลอดภัย (ทำแล้ว): plate API ตรวจ Origin/Host (กัน CSRF/DNS rebinding) + token เทียบแบบ constant-time; onclick ใช้ `esc(JSON.stringify(v))`; ตัดอักขระอันตรายใน empId; ยกเลิก session เมื่อเปลี่ยนรหัส/บทบาท/แผนก; ล็อกการล็อกอิน (Apps Script 10 ครั้ง/ชื่อ, Node 10/IP + 30/ชื่อ, เชื่อ XFF เฉพาะจาก loopback); เตือนบัญชีรหัสอ่อน (`weakUsers`); `X-Frame-Options: SAMEORIGIN`

- **ชุดฟีเจอร์จากระบบแผนเดิม (17 ข้อ)**: วันหยุดบริษัท `#/holidays` · รอบ QC `#/qc` · เอกสารแก้ไขงาน `#/rework` (ขึ้นเป็นงานด่วนใน planCheck แถว `rw:1`, sid `rw:<id>`) · แผนส่ง-แบ่งส่ง-งานฝาก `#/delivery/{job|fark|done|car}[/jobId]` แบบหน้าต่างเดิม (`dlData`/`dlSaveBatch` · qty ว่าง = ที่เหลือ คิดใน `dlUse` · fk = งานฝากรอเรียก · ส่งครบยอด = ปิดขั้น DLV ผ่าน `dlSync`) + ใบจัดรถ/ใบปะหน้าห่อ/ใบกำกับพาเลท · จำลองงาน `#/sim` (`simulateJob(o)` ใช้ `schedule()` เดียวกับแผนจริง mode auto: งานจำลองต่อท้ายคิว / `rush` แทรกคิว + impact · ชิ้นส่วนขนานกัน · ex = เผื่อเวลา · `simSave/simList/simGet/simDelete` ตาราง SimSaved · `simCommit` สร้างงานรอลงแผน) · งานวันนี้ติ๊กหลายงาน `#/today` (`bulkComplete`) · Timeline `#/timeline` + การ์ดในหน้างาน · ปฏิทิน `#/calendar/week|machine|due` · คัดลอกขั้นตอนจากงานเก่า (ปรับยอดตามจำนวนสั่ง) · จัดคิวอัตโนมัติ + คืนแผน + จำลองงาน `#/autoplan` (`schedule()` ใน Core) · อีเมล PPC/บัญชี+CSV (`_mailTick`: Apps Script ใช้ trigger `setupMailTrigger`, Node เรียกใน backupTick แล้วส่งผ่านสะพาน action `mail`) · KPI `#/kpi` · หยุดซ่อมเครื่อง `#/downtime` (หักกำลังเครื่อง) · นัดส่งไฟล์ `#/filedue` · นัดดูสีในขั้นพิมพ์ · คลังงานเก่า `#/archive`
- กำลังเครื่องฝั่งหน้าเว็บ: `pcWork(d)` (ไม่ใช่อาทิตย์/วันหยุด) และ `pcCapR(r,m,d)` (หักหยุดซ่อม) — ใช้ทั้งภาระงาน ตรวจแผน ใบงานรายวัน ปฏิทิน
- สิทธิ์: QC = admin/แผนก QC · จัดส่ง = admin/DLV · นัดส่งไฟล์ = admin/GRA · หยุดซ่อม/งานซ่อม = แผนกตัวเอง
- จำลองงาน `#/sim`: `simulateJob(token,o)` → `{start,finish,due,ok,late,parts,nEst,impact}` · `o.rush` = แทรกคิว (ดู `impact.jobs` งานจริงที่โดนเลื่อน) · `simCommit` สร้างงานรอลงแผน · `simSave/simList/simGet/simDelete` · หน้าเว็บจำค่าฟอร์มใน localStorage `pt_sim`
- แผนส่ง `#/delivery/{job|fark|done|car}[/jobId]`: แก้หลายรอบแล้วกดบันทึกทีเดียว (`dlSaveBatch` ops `{t:'upd'|'add',...}`) · ที่เก็บงานฝาก `setStoreLoc` (เช่น "01/12/26 = 500") · จัดรถอัตโนมัติ `dlAutoTruck` (จำกัดน้ำหนัก/คิว/ชั่วโมงต่อคัน)
- ไม่ได้ทำ: เวลาเดินทางจาก Google Maps (ต้องใช้ API key)

## 5. ข้อตกลงในการทำงาน (สำคัญ)
1. **ตอบผู้ใช้เป็นภาษาไทย** อธิบายสั้น ชัด เป็นขั้นตอน (ผู้ใช้ไม่ใช่โปรแกรมเมอร์)
2. **Mobile-first** — ตรวจด้วย Playwright ที่ 390px ทุกครั้งที่แก้ UI
3. ไอคอน: ฟอนต์ PTLine (subset **76 glyph** เท่านั้น) ใช้ได้เฉพาะ codepoint ที่มีอยู่ เช่น `` (นาฬิกา ใช้แทนปฏิทิน — **ไม่มีไอคอนปฏิทิน**), ``, ``, ``, `` · ฟังก์ชัน `stripIco` ซ่อนไอคอนนำหน้าในเมนู/ปุ่ม/หัวข้อ ใช้คลาส `.keepIco` ถ้าต้องการให้แสดง · ไม่ใช้อีโมจิ
4. ส่งค่าข้อความเข้า onclick ต้องใช้ `esc(JSON.stringify(v))` เสมอ (กัน XSS)
5. แก้โค้ดแล้ว **เพิ่มเวอร์ชันทั้ง 2 ที่ให้ตรงกัน**: `APP_VERSION` (Core.gs) และ `UI_VERSION` (Index.html) รูปแบบ `YYYY.MM.DD-x`
6. ลำดับก่อน commit: `node tools/test.js` (ต้องขึ้น "ผ่านทั้งหมด 34 ชุดทดสอบ") → `node tools/test-server.js` ("ผ่านทั้งหมด 11 ชุดทดสอบ (เซิร์ฟเวอร์)") → `node tools/build-demo.js` (สร้าง docs/index.html ใหม่) → commit
7. **ห้าม commit**: ชื่อพนักงานจริง, ID ชีตจริง, ข้อมูลแผน/ลูกค้า/PDF จริง, ไฟล์ระบบเพลท (`plate/` อยู่ใน .gitignore), ไฟล์ zip (`dist/` อยู่ใน .gitignore)
8. ไม่เปิด PR เว้นแต่ผู้ใช้ขอ · ทำงานบน branch ที่ระบบกำหนดให้ (ประวัติเดิมอยู่ที่ `claude/print-job-tracking-system-m4bum7`)
9. ทดสอบหน้าตาจริงด้วย Playwright ทั้งเดโมและเซิร์ฟเวอร์จริง แล้วส่งภาพให้ผู้ใช้ดูเมื่อเป็นงาน UI

## 6. รันทดสอบเซิร์ฟเวอร์ในเครื่อง
```bash
cd server
mkdir -p /tmp/srvdata && echo '{"port":18100,"platePort":18101}' > /tmp/srvdata/config.json
DATA_DIR=/tmp/srvdata PLATE_DIR=/path/to/plate PORT=18100 node server.js
# ล็อกอินครั้งแรก admin / admin1234 · หยุด: pkill -f "node server.js"
```
ค่าใน `config.json` ของเซิร์ฟเวอร์: port, platePort, plateDept, plateToken, plateOrigins, plateHosts, publicUrl, bridgeUrl, bridgeKey, sheetsEveryMin, backupTime, keepBackups

## 7. แพ็กไฟล์ส่งให้ผู้ใช้ (zip สำหรับเครื่อง Windows)
โครงสร้าง `PrintTracker/`:
- `apps-script/` ← Code.gs, Core.gs, Index.html, appsscript.json
- `server/` ← ทุกไฟล์ใน `git ls-files server` (ยกเว้น `server/data/`)
- `plate/` ← `index.html`, `DailyLog_AppsScript.gs`, `อ่านก่อน-ระบบเพลท.txt` (ไฟล์ส่วนตัว ได้จาก zip เดิมของผู้ใช้)

zip ด้วย python `zipfile` (ชื่อไฟล์ภาษาไทย) ไปที่ `dist/PrintTracker-server.zip` แล้วส่งให้ผู้ใช้ · ผู้ใช้อัปเดตโดย **วางทับ** โฟลเดอร์เดิม (ไม่ทับ `data/` → ข้อมูลไม่หาย) แล้วรัน `restart-server.bat`
ถ้าใช้ Apps Script ด้วย: วาง Code.gs, Core.gs, Index ใหม่ครบ 3 ไฟล์ → รัน `setup` → Deploy เวอร์ชันใหม่

## 8. เดโม (artifact)
`docs/index.html` เผยแพร่เป็น artifact ให้ผู้ใช้ลองบนมือถือได้ — artifact เดิมเป็นของบัญชีเก่า **บัญชีใหม่ต้องสร้าง artifact ใหม่** (publish `docs/index.html` แล้วส่งลิงก์ใหม่ให้ผู้ใช้)

## 9. เรื่องที่แนะนำไว้แต่ยังไม่ได้ทำ (รอผู้ใช้ตัดสินใจ)
- บังคับรหัสผ่านขั้นต่ำ 6 ตัว
- เปลี่ยนการ hash รหัสผ่านให้แข็งแรงขึ้น (ต้องมีขั้นย้ายข้อมูล)
- ใส่สิทธิ์เข้าถึงไฟล์ PDF `/files/` (ตอนนี้เป็นลิงก์ที่เดายาก)
- ตั้ง `plateToken` เสมอเมื่อเปิดให้เข้าจากภายนอก (tunnel)

## 10. วิธีเริ่มงานต่อ (สำหรับ Claude คนใหม่)
1. อ่านไฟล์นี้ + `README.md` + `server/README-WINDOWS.md`
2. อ่าน "บันทึกส่วนตัว" ที่ผู้ใช้แนบมา (ID ชีต, ไฟล์เพลท) — เก็บไว้ใช้ในเซสชันเท่านั้น
   - โค้ดระบบแผนเดิมของโรงงาน (ใช้เป็นต้นแบบหน้าจอ/การคำนวณ เช่น จำลองงาน แผนส่ง) อยู่ในแพ็กส่วนตัวโฟลเดอร์ `โค้ดระบบแผนเดิม/` — อ่านอ้างอิงได้ แต่ **ห้าม commit / ห้ามคัดลอกอีเมลหรือ ID ในนั้น**
3. `git log --oneline -20` ดูงานล่าสุด แล้วรันชุดทดสอบให้ผ่านก่อนแก้อะไร
4. ถามผู้ใช้ว่าต่อจากเรื่องไหน
