/**
 * Core.gs — ตรรกะหลักของระบบติดตามงานพิมพ์ (ไม่ผูกกับ Google Sheets โดยตรง)
 * ใช้ร่วมกันทั้งบน Google Apps Script (SheetStore) และโหมดทดลองในเบราว์เซอร์ (LocalStore)
 *
 * store ต้องมีเมธอด: read(table), insert(table,obj), update(table,key,val,patch),
 *                    remove(table,key,val), uuid(), hash(text), saveFile(name,mime,base64),
 *                    getSecret(name), setSecret(name,value), httpPost(url,headers,body) -> {status,text}
 */

/** เวอร์ชันของระบบ — ต้องตรงกับ UI_VERSION ใน Index.html (ถ้าไม่ตรง แปลว่าอัปเดตไฟล์ไม่ครบ) */
var APP_VERSION = '2026.12.07-l';

var SCHEMA = {
  Users: ['username', 'passHash', 'salt', 'displayName', 'dept', 'role', 'status', 'createdAt', 'approvedBy'],
  Sessions: ['token', 'username', 'expiresAt'],
  Departments: ['code', 'name', 'order', 'kind', 'subtypes', 'unit', 'sigLabel', 'keywords', 'color', 'active', 'division', 'headcount', 'phase', 'langs', 'waitPaper'],
  Jobs: ['jobId', 'jobNo', 'jobName', 'customer', 'openDate', 'dueDate', 'qty', 'unit', 'size', 'pages', 'paper',
    'colors', 'note', 'priority', 'status', 'pdfUrl', 'rawText', 'createdBy', 'createdAt', 'updatedAt', 'plannedBy', 'plannedAt', 'archived', 'storeLoc'],
  Steps: ['stepId', 'jobId', 'seq', 'dept', 'subtype', 'detail', 'unit', 'targetQty', 'targetSigs', 'wasteAllow',
    'paperType', 'paperBrand', 'paperSize', 'reams', 'status', 'goodQty', 'wasteQty', 'doneSigs', 'assignee',
    'startedAt', 'finishedAt', 'updatedAt', 'items', 'planStart', 'planEnd', 'planHrs', 'planAuto', 'colorAppt', 'colorNote'],
  Logs: ['logId', 'stepId', 'jobId', 'dept', 'username', 'at', 'action', 'good', 'waste', 'sigs', 'note', 'item'],
  Settings: ['key', 'value'],
  /** เครื่องจักร / ขั้นตอนผลิต (นำเข้าจากชีตแผนผลิต: ตั้งค่าเครื่อง + กระบวนการผลิต) */
  Machines: ['machine', 'dept', 'pcode', 'unit', 'method', 'rate', 'setupHrs', 'minDays', 'minPeople', 'hrsPerDay', 'pmHrs',
    'substitutes', 'note', 'active'],
  /** พนักงานฝ่ายผลิต (นำเข้าจากชีตแผนผลิต: เช็คชื่อรายวัน) */
  Staff: ['empId', 'name', 'dept', 'group', 'division', 'shift', 'active', 'updatedAt'],
  /** วันหยุดประจำปีของบริษัท (ไม่นับเป็นวันทำงาน ในภาระงาน/ใบงาน/จัดคิว) */
  Holidays: ['date', 'name'],
  /** รอบตรวจ QC: 1 แถว = 1 รอบ ของงาน/ชิ้นส่วน */
  QcRounds: ['qcId', 'jobId', 'stepId', 'part', 'round', 'planDate', 'result', 'qty', 'defect', 'note', 'by', 'at', 'createdAt'],
  /** เอกสารแก้ไขงาน (Rework): 1 แถว = 1 ขั้นที่ต้องซ่อม · docNo เดียวกัน = เอกสารเดียวกัน */
  Rework: ['rwId', 'docNo', 'jobId', 'part', 'shortQty', 'unit', 'cause', 'seq', 'dept', 'machine', 'qty', 'todo', 'planDate', 'hrs', 'status', 'by', 'createdAt', 'doneBy', 'doneAt', 'qcId'],
  /** แผนส่ง: 1 แถว = 1 รอบส่ง (แบ่งส่งได้หลายรอบ) */
  Deliveries: ['dlId', 'jobId', 'round', 'planDate', 'planTime', 'qty', 'unit', 'place', 'zone', 'contact', 'pallets', 'kg', 'truck', 'tripSeq', 'status', 'sentQty', 'sentAt', 'note', 'by', 'createdAt', 'slot', 'addr', 'hrs', 'fk', 'fkAt'],
  /** บันทึกหยุดซ่อมเครื่อง (หักออกจากกำลังผลิตของวันนั้น) */
  Downtime: ['dtId', 'dept', 'machine', 'date', 'start', 'end', 'hrs', 'cause', 'by', 'createdAt'],
  /** นัดส่งไฟล์งาน / อุปกรณ์จากลูกค้า */
  FileDue: ['fdId', 'date', 'customer', 'sales', 'jobNo', 'jobName', 'item', 'type', 'contact', 'note', 'status', 'arrivedAt', 'by', 'createdAt'],
  /** ประวัติก่อนจัดคิวอัตโนมัติ (ใช้ ↩ คืนแผนเดิม) */
  PlanHist: ['histId', 'at', 'by', 'stepId', 'data'],
  /** ผลจำลองงานที่บันทึกไว้ (เก็บ 200 รายการล่าสุด) */
  SimSaved: ['simId', 'name', 'data', 'info', 'by', 'at']
};

/**
 * kind: plan | purchase | print | fold | general | support (แผนกสนับสนุน ไม่รับขั้นตอนงาน เช่น ผสมสี สโตร์)
 * subtypes = รายชื่อเครื่องจักร/ขั้นตอนของแผนก (ตรงกับชีต "ตั้งค่าเครื่อง" ของแผนผลิต) · headcount = กำลังคนตามแผน
 */
var DEFAULT_DEPARTMENTS = [
  { code: 'PPC', name: 'PPC วางแผน/ติดตาม', order: 1, kind: 'plan', subtypes: '', unit: '', sigLabel: '', keywords: '', color: '#1e40af', division: 'ฝ่ายก่อนพิมพ์', headcount: 3, phase: 'pre' },
  { code: 'PUR', name: 'จัดซื้อ / สั่งกระดาษ', order: 2, kind: 'purchase', subtypes: 'สั่งกระดาษ', unit: 'รีม', sigLabel: '', keywords: 'กระดาษ,รีม,สั่งซื้อ', color: '#7c3aed', division: 'ฝ่ายก่อนพิมพ์', headcount: '', phase: 'pre' },
  { code: 'BLK', name: 'ทำบล็อก', order: 4, kind: 'general', subtypes: 'ทำ Block ไดคัท,ทำ Block K,ทำ Block นูน', unit: 'ชุด', sigLabel: '', keywords: 'บล็อก,บล็อค,block', color: '#a21caf', division: 'ฝ่ายก่อนพิมพ์', headcount: '', phase: 'pre' },
  { code: 'GRA', name: 'กราฟฟิก', order: 3, kind: 'general', subtypes: 'Proof + Mockup', unit: 'งาน', sigLabel: '', keywords: 'กราฟฟิค,กราฟิก,อาร์ตเวิร์ค,artwork,ไฟล์งาน,ออกแบบ,จัดหน้า,mockup', color: '#db2777', division: 'ฝ่ายก่อนพิมพ์', headcount: 4, phase: 'pre' },
  { code: 'ODM', name: 'ออนดีมานด์', order: 4, kind: 'general', subtypes: 'ออนดีมานด์ Indigo 7500,ออนดีมานด์ Konica C6085,ออนดีมานด์ Konica C7120 (ขาวดำ)', unit: 'แผ่น', sigLabel: '', keywords: 'ออนดีมานด์,ondemand,ออดิมา,ปรู๊ฟ,ดิจิตอล,ดิจิทัล,indigo,konica', color: '#ea580c', division: 'ฝ่ายก่อนพิมพ์', headcount: 3, phase: 'press' },
  { code: 'PLT', name: 'เพลท', order: 4, kind: 'general', subtypes: 'ตรวจเพลท,ออกเพลท', unit: 'กรอบ', sigLabel: '', keywords: 'เพลท,เพลต,plate,ctp', color: '#0891b2', division: 'ฝ่ายก่อนพิมพ์', headcount: 2, phase: 'pre' },
  { code: 'PRN', name: 'พิมพ์', order: 6, kind: 'print', subtypes: 'พิมพ์ CD,พิมพ์ SM,พิมพ์ ZP1,พิมพ์ ZP2,พิมพ์ Komori', unit: 'แผ่น', sigLabel: 'ยกพิมพ์', keywords: 'พิมพ์,4 สี,สี่สี,offset', color: '#16a34a', division: 'ฝ่ายพิมพ์', headcount: 22, phase: 'press' },
  { code: 'CUT', name: 'ตัด', order: 7, kind: 'general', subtypes: 'ตัดกระดาษเข้าเครื่อง,ตัดก่อนพับ,ตัดปลิวงานสำเร็จ', unit: 'แผ่น', sigLabel: '', keywords: 'ตัด,ตัดเจียน', color: '#65a30d', division: 'ขึ้นตรงฝ่ายผลิต', headcount: 6, phase: 'post' },
  { code: 'LAM', name: 'เคลือบ', order: 8, kind: 'general', subtypes: 'เคลือบ PVC,เคลือบ Waterbase', unit: 'แผ่น', sigLabel: '', keywords: 'เคลือบ,ลามิเนต,laminate,pvc,waterbase', color: '#0d9488', division: 'ฝ่ายหลังพิมพ์', headcount: 2, phase: 'post' },
  { code: 'FLD', name: 'พับ', order: 9, kind: 'fold', subtypes: 'เครื่องพับ 1,เครื่องพับ 2,เครื่องพับ 3,เครื่องพับฉลากยา', unit: 'แผ่น', sigLabel: 'ยกพับ', keywords: 'พับ', color: '#ca8a04', division: 'ฝ่ายหลังพิมพ์', headcount: 9, phase: 'post' },
  { code: 'HND', name: 'ทำมือ', order: 10, kind: 'general', subtypes: 'นับงานก่อนตัด,ทำมือ (ก่อนเข้าเล่ม),ทำมือ (ปกติ),ทำมือ,ทำมือ: เก็บชุด,ทำมือ: กาวหัว,ทำมือ: กรีด,ทำมือ: เข้าหัว,ทำมือ: ติดเทป,ทำมือ: ติด sticker,ทำมือ: ใส่ถุง,ทำมือ: แพ็คโหล', unit: 'ชิ้น', sigLabel: '', keywords: 'ทำมือ,นับงาน,เก็บชุด,ติดเทป,sticker,ใส่ถุง,แพ็คโหล', color: '#a16207', division: 'ฝ่ายหลังพิมพ์', headcount: 9, phase: 'post' },
  { code: 'BND', name: 'เข้าเล่ม', order: 11, kind: 'general', subtypes: 'เก็บเล่มเครื่อง,เก็บเล่มมือ,ไสกาวใหญ่,ไสกาว 4 หัว,ตัด 3 ด้าน,เย็บมุงหลังคาเครื่อง,เย็บมุงหลังคา manual', unit: 'เล่ม', sigLabel: '', keywords: 'เข้าเล่ม,ไสกาว,เย็บมุงหลังคา,เย็บลวด,เย็บ,เก็บเล่ม', color: '#9333ea', division: 'ฝ่ายหลังพิมพ์', headcount: 14, phase: 'post' },
  { code: 'HCV', name: 'ปกแข็ง', order: 12, kind: 'general', subtypes: 'เย็บกี่,ปกแข็ง,หุ้มฐานปฏิทิน,เจาะรูเข้าห่วง', unit: 'เล่ม', sigLabel: '', keywords: 'ปกแข็ง,เย็บกี่,ห่วง,ปฏิทิน', color: '#be123c', division: 'ฝ่ายหลังพิมพ์', headcount: 7, phase: 'post' },
  { code: 'DIE', name: 'ไดคัท-ปั๊ม', order: 13, kind: 'general', subtypes: 'Auto ไดคัท+ปั๊มนูน,ปั๊มนูน manual 1,ไดคัท manual 1,ไดคัท manual 2,ไดคัท manual 3,แกะชิ้นงาน,เครื่องแกะไดคัท,ปะกาว', unit: 'ชิ้น', sigLabel: '', keywords: 'ไดคัท,die cut,diecut,ปะกาว,ปั๊ม,แกะชิ้นงาน', color: '#4f46e5', division: 'ฝ่ายหลังพิมพ์', headcount: 11, phase: 'post' },
  { code: 'SUP', name: 'ส่งจ้าง Sup ผลิต', order: 14, kind: 'general', subtypes: 'พิมพ์ Ondemand size ใหญ่,UV/SPOT UV,ปั๊มฟอยล์,เข้าปกแข็ง+งานจั่วปัง', unit: 'งาน', sigLabel: '', keywords: 'ส่งซัพ,supplier,uv,spot uv,ฟอยล์,จั่วปัง', color: '#78716c', division: 'ส่งจ้างภายนอก', headcount: '', phase: 'ship' },
  { code: 'QC', name: 'คุณภาพ (QC)', order: 15, kind: 'general', subtypes: 'QC', unit: 'ชิ้น', sigLabel: '', keywords: 'qc,ตรวจสอบคุณภาพ', color: '#0f766e', division: 'ขึ้นตรงฝ่ายผลิต', headcount: 3, phase: 'post' },
  { code: 'PCK', name: 'แพ็คกิ้ง', order: 16, kind: 'general', subtypes: 'ชริ้งค์ฟิล์ม,แพ็คกิ้ง', unit: 'ห่อ', sigLabel: '', keywords: 'แพ็ค,แพค,บรรจุ,ห่อ,ชริ้งค์', color: '#57534e', division: 'ฝ่ายหลังพิมพ์', headcount: 5, phase: 'post' },
  { code: 'DLV', name: 'จัดส่ง', order: 17, kind: 'general', subtypes: '', unit: 'งาน', sigLabel: '', keywords: 'จัดส่ง,ขนส่ง', color: '#0369a1', division: 'ขึ้นตรงฝ่ายผลิต', headcount: 1, phase: 'ship' },
  { code: 'MIX', name: 'ผสมสี', order: 18, kind: 'support', subtypes: '', unit: '', sigLabel: '', keywords: '', color: '#c026d3', division: 'ฝ่ายพิมพ์', headcount: 1, phase: 'press' },
  { code: 'STO', name: 'สโตร์', order: 19, kind: 'support', subtypes: '', unit: '', sigLabel: '', keywords: '', color: '#475569', division: 'ฝ่ายพิมพ์', headcount: 2, phase: 'press' },
  { code: 'OTH', name: 'อื่นๆ', order: 20, kind: 'general', subtypes: '', unit: 'ชิ้น', sigLabel: '', keywords: '', color: '#64748b', division: '', headcount: '', phase: 'post' }
];

/** ขั้นตอนทำบล็อก (ในชีตอยู่ใต้ PPC) -> แผนกทำบล็อก */
function isBlockMachine(name) { return /block|บล็อ[กค]/i.test(String(name || '')); }

/** ชื่อแผนกในชีตแผนผลิต -> รหัสแผนกในระบบ (ขั้นตอน "PPC" ในชีตเครื่องจักร = งานสั่งกระดาษ/ทำบล็อก -> PUR) */
var FACTORY_DEPT_ALIASES = {
  'PPC': 'PPC', 'กราฟฟิก': 'GRA', 'กราฟฟิค': 'GRA', 'เพลท': 'PLT', 'เพลต': 'PLT', 'ออนดีมานด์': 'ODM', 'ออดิมา': 'ODM', 'พิมพ์': 'PRN',
  'ผสมสี': 'MIX', 'สโตร์': 'STO', 'เคลือบ': 'LAM', 'พับ': 'FLD', 'เข้าเล่ม': 'BND', 'ปกแข็ง': 'HCV', 'ไดคัท-ปั๊ม': 'DIE', 'ไดคัท': 'DIE',
  'ทำมือ': 'HND', 'แพ็คกิ้ง': 'PCK', 'แพ็ค': 'PCK', 'ตัด': 'CUT', 'คุณภาพ': 'QC', 'QC': 'QC', 'จัดส่ง': 'DLV', 'ส่งจ้าง Sup ผลิต': 'SUP'
};

/**
 * เครื่องจักร/ขั้นตอนผลิตมาตรฐาน (จากชีตแผนผลิต — กดนำเข้าใหม่ได้ทุกเมื่อในหน้า "เครื่องจักร & พนักงาน")
 * [เครื่อง, แผนก, รหัส, หน่วย, วิธีคำนวณ, ค่ามาตรฐาน, ตั้งเครื่อง(ชม.), ต่ำสุด(วัน), คนขั้นต่ำ, ชม./วัน, PM(ชม.), เครื่องทดแทน, หมายเหตุ]
 */
var DEFAULT_MACHINES = [
  ['Proof + Mockup', 'GRA', 'P01', 'งาน', 'วัน (คงที่)', '', '', 1, '', 14.5, 0, '', ''],
  ['สั่งกระดาษ', 'PUR', 'P02', 'งาน', 'วัน (คงที่)', '', '', 1, '', 14.5, 0, '', ''],
  ['ทำ Block ไดคัท', 'BLK', 'P43', 'งาน', 'วัน (คงที่)', '', '', 1, '', 14.5, 0, '', 'ทำคู่ขนานหลัง Proof ต้องเสร็จก่อนไดคัท/ปั๊มนูน'],
  ['ทำ Block K', 'BLK', 'P44', 'งาน', 'วัน (คงที่)', '', '', 1, '', 14.5, 0, '', 'ทำคู่ขนานหลัง Proof ต้องเสร็จก่อนไดคัท/ปั๊มนูน'],
  ['ทำ Block นูน', 'BLK', 'P45', 'งาน', 'วัน (คงที่)', '', '', 1, '', 14.5, 0, '', 'ทำคู่ขนานหลัง Proof ต้องเสร็จก่อนไดคัท/ปั๊มนูน'],
  ['ตรวจเพลท', 'PLT', 'P03', 'ยก', 'นาที/หน่วย', 20, '', '', '', 14.5, 0, '', '20 นาที ต่อกรอบ (1 กรอบ = 1 ด้านของยก)'],
  ['ออกเพลท', 'PLT', 'P04', 'ยก', 'นาที/หน่วย', 7, '', '', '', 14.5, 0, '', '7 นาที ต่อชิ้น (สีละ 1 ชิ้น ต่อกรอบ)'],
  ['ตัดกระดาษเข้าเครื่อง', 'CUT', 'P05', 'รีม', 'หน่วย/ชม.', 15, 0, '', 2, 14.5, 0, '', '15 รีม/ชม. ใช้คนอย่างน้อย 2 คน'],
  ['ตัดก่อนพับ', 'CUT', 'P12', 'ใบพิมพ์', 'หน่วย/ชม.', 15000, 0.3333, '', 2, 14.5, 0, '', '15,000 ใบพิมพ์/ชม. ใช้คนอย่างน้อย 2 คน'],
  ['ตัดปลิวงานสำเร็จ', 'CUT', 'P14', 'ใบพิมพ์', 'หน่วย/ชม.', 10000, 0.3333, '', 2, 14.5, 0, '', '10,000 ใบพิมพ์/ชม. ใช้คนอย่างน้อย 2 คน'],
  ['พิมพ์ CD', 'PRN', 'P06', 'ใบพิมพ์', 'หน่วย/ชม.', 8000, 0.5, '', '', 22.5, 1.5, '', '4 สี/รอบ · ตั้งเครื่อง 0.5 ชม./ยก/รอบ'],
  ['พิมพ์ SM', 'PRN', 'P07', 'ใบพิมพ์', 'หน่วย/ชม.', 8000, 0.5, '', '', 22.5, 1.5, '', '4 สี/รอบ · ตั้งเครื่อง 0.5 ชม./ยก/รอบ'],
  ['พิมพ์ ZP1', 'PRN', 'P08', 'ใบพิมพ์', 'หน่วย/ชม.', 8000, 0.5, '', '', 22.5, 1.5, 'พิมพ์ ZP2, พิมพ์ Komori', '2 สี/รอบ · ตั้งเครื่อง 0.5 ชม./ยก/รอบ'],
  ['พิมพ์ ZP2', 'PRN', 'P09', 'ใบพิมพ์', 'หน่วย/ชม.', 8000, 0.5, '', '', 22.5, 1.5, 'พิมพ์ ZP1, พิมพ์ Komori', '2 สี/รอบ · ตั้งเครื่อง 0.5 ชม./ยก/รอบ'],
  ['พิมพ์ Komori', 'PRN', 'P50', 'ใบพิมพ์', 'หน่วย/ชม.', 12000, 0.5, '', '', 22.5, 1.5, 'พิมพ์ ZP1, พิมพ์ ZP2', '1 สี/รอบ · พิมพ์ได้ 1/0, 1/1'],
  ['ออนดีมานด์ Indigo 7500', 'ODM', 'P40', 'ใบพิมพ์', 'หน่วย/ชม.', 6000, 0.25, '', 1, 22.5, 0, 'ออนดีมานด์ Konica C6085', '100 ใบพิมพ์/นาที (สี) · calibrate 15 นาที/งาน'],
  ['ออนดีมานด์ Konica C6085', 'ODM', 'P62', 'ใบพิมพ์', 'หน่วย/ชม.', 3600, 0.25, '', 1, 22.5, 0, 'ออนดีมานด์ Indigo 7500', '60 ใบพิมพ์/นาที (สี) · calibrate 15 นาที/งาน'],
  ['ออนดีมานด์ Konica C7120 (ขาวดำ)', 'ODM', 'P41', 'ใบพิมพ์', 'หน่วย/ชม.', 4200, 0.25, '', 1, 22.5, 0, '', '70 ใบพิมพ์/นาที (ขาวดำ) · calibrate 15 นาที/งาน'],
  ['เคลือบ PVC', 'LAM', 'P10', 'หน้า', 'หน่วย/ชม.', 700, 0.3333, '', '', 22.5, 0, '', ''],
  ['เคลือบ Waterbase', 'LAM', 'P11', 'หน้า', 'หน่วย/ชม.', 700, 0.5, '', '', 22.5, 0, '', ''],
  ['เครื่องพับ 1', 'FLD', 'P15', 'ใบ', 'หน่วย/ชม.', 12000, 0.5, '', 2, 22.5, 0, 'เครื่องพับ 2, เครื่องพับ 3', 'ขนาด 10x10 – 31x43 นิ้ว · กระดาษ 48–157 แกรม'],
  ['เครื่องพับ 2', 'FLD', 'P16', 'ใบ', 'หน่วย/ชม.', 8000, 0.5, '', 2, 22.5, 0, 'เครื่องพับ 1, เครื่องพับ 3', 'ขนาด 10x10 – 31x43 นิ้ว · กระดาษ 48–157 แกรม'],
  ['เครื่องพับ 3', 'FLD', 'P17', 'ใบ', 'หน่วย/ชม.', 6500, 0.5, '', 2, 22.5, 0, 'เครื่องพับ 1, เครื่องพับ 2', 'ขนาด 10x10 – 31x43 นิ้ว · กระดาษ 48–157 แกรม'],
  ['เครื่องพับฉลากยา', 'FLD', 'P18', 'ใบ', 'หน่วย/ชม.', 20000, 0.5, '', 4, 22.5, 0, '', 'ใช้ 4 คน · พับพิเศษ (P52) 8,000 ใบ/ชม. 2 คน'],
  ['นับงานก่อนตัด', 'HND', 'P13', 'ใบ', 'วินาที/หน่วย', 0.4, '', '', '', 14.5, 0, '', '2 วินาที ต่อ 5 ใบ + เผื่อ 30 นาที'],
  ['ทำมือ (ก่อนเข้าเล่ม)', 'HND', '', 'ตามงานย่อย', 'ตามงานย่อย', '', '', '', '', 14.5, 0, '', ''],
  ['ทำมือ (ปกติ)', 'HND', '', 'ตามงานย่อย', 'ตามงานย่อย', '', '', '', '', 14.5, 0, '', ''],
  ['ทำมือ', 'HND', 'P35', 'ตามงานย่อย', 'ตามงานย่อย', '', '', '', '', 14.5, 0, '', 'คิดเวลาจากงานย่อย (ทำมือ: ...) · กลุ่มเดียวกันแบ่งคนทำพร้อมกันได้ · ต่างกลุ่มทำต่อกัน'],
  ['ทำมือ: เก็บชุด', 'HND', 'P54', 'เล่ม', 'หน่วย/ชม.', 100, '', '', 1, 14.5, 0, '', 'ต่อคน · กลุ่มงาน 1'],
  ['ทำมือ: กาวหัว', 'HND', 'P55', 'ชุด', 'หน่วย/ชม.', 500, '', '', 1, 14.5, 0, '', 'ต่อคน · กลุ่มงาน 2'],
  ['ทำมือ: กรีด', 'HND', 'P56', 'ชุด', 'หน่วย/ชม.', 500, '', '', 1, 14.5, 0, '', 'ต่อคน · กลุ่มงาน 2'],
  ['ทำมือ: เข้าหัว', 'HND', 'P57', 'ชิ้น', 'หน่วย/ชม.', 350, '', '', 1, 14.5, 0, '', 'ต่อคน · กลุ่มงาน 2'],
  ['ทำมือ: ติดเทป', 'HND', 'P58', 'ชิ้น', 'วินาที/หน่วย', 10, '', '', 1, 14.5, 0, '', 'วินาทีต่อชิ้นต่อคน · กลุ่มงาน 3'],
  ['ทำมือ: ติด sticker', 'HND', 'P59', 'ชิ้น', 'วินาที/หน่วย', 10, '', '', 1, 14.5, 0, '', 'วินาทีต่อชิ้นต่อคน · กลุ่มงาน 3'],
  ['ทำมือ: ใส่ถุง', 'HND', 'P60', 'ชิ้น', 'วินาที/หน่วย', 10, '', '', 1, 14.5, 0, '', 'วินาทีต่อชิ้นต่อคน · กลุ่มงาน 3'],
  ['ทำมือ: แพ็คโหล', 'HND', 'P61', 'โหล', 'หน่วย/ชม.', 30, '', '', 1, 14.5, 0, '', 'ต่อคน · กลุ่มงาน 3 (ยอด ÷ 12 = จำนวนโหล)'],
  ['เก็บเล่มเครื่อง', 'BND', 'P19', 'ชุด (20 ยก)', 'หน่วย/ชม.', 500, 0.3333, '', 3, 14.5, 0, '', 'รอบ = จำนวนยก ÷ 20 (ปัดขึ้น)'],
  ['เก็บเล่มมือ', 'BND', 'P20', 'เล่ม', 'หน่วย/ชม.', 200, '', '', '', 14.5, 0, '', ''],
  ['ไสกาวใหญ่', 'BND', 'P21', 'เล่ม', 'หน่วย/ชม.', 2000, 0.5, '', 4, 14.5, 0, 'ไสกาว 4 หัว', ''],
  ['ไสกาว 4 หัว', 'BND', 'P22', 'เล่ม', 'หน่วย/ชม.', 500, 0.5, '', 2, 14.5, 0, 'ไสกาวใหญ่', ''],
  ['ตัด 3 ด้าน', 'BND', 'P23', 'ครั้งตัด', 'วินาที/ครั้งตัด', 15, 0.5, '', 4, 14.5, 0, '', ''],
  ['เย็บมุงหลังคาเครื่อง', 'BND', 'P25', 'เล่ม', 'หน่วย/ชม.', 1500, 0.3333, '', 6, 14.5, 0, '', 'ใช้ 6 คน'],
  ['เย็บมุงหลังคา manual', 'BND', 'P51', 'เล่ม', 'หน่วย/ชม.', 1800, '', '', 2, 14.5, 0, '', '2 คน = 1,800 เล่ม/ชม. · 1 คน = 1,500'],
  ['เย็บกี่', 'HCV', 'P24', 'เล่ม', 'หน่วย/ชม.', 100, 0.3333, '', '', 14.5, 0, '', '1–9 ยก/เล่ม = 100 เล่ม/ชม. · 10 ยกขึ้นไป (P53) 90 เล่ม/ชม.'],
  ['ปกแข็ง', 'HCV', 'P26', 'เล่ม', 'หน่วย/ชม.', 30, 0.3333, '', '', 14.5, 0, '', 'รวม ติดปลิว เข้ากาวข้าง ติดคิ้ว ติดริบบิ้น มัดปก'],
  ['หุ้มฐานปฏิทิน', 'HCV', 'P48', 'ชิ้น', 'หน่วย/ชม.', 500, 0.3333, '', '', 14.5, 0, '', 'หุ้มฐานก่อนเข้าห่วง'],
  ['เจาะรูเข้าห่วง', 'HCV', 'P27', 'เล่ม', 'หน่วย/วัน', 6000, 0.5, '', '', 14.5, 0, '', ''],
  ['Auto ไดคัท+ปั๊มนูน', 'DIE', 'P28', 'ใบพิมพ์', 'หน่วย/ชม.', 3500, 1, '', 2, 14.5, 0, '', 'ปั๊มนูนทำก่อนไดคัทเสมอ · ตั้งเครื่อง 1 ชม./กระบวนการ'],
  ['ปั๊มนูน manual 1', 'DIE', 'P29', 'ใบ', 'หน่วย/ชม.', 600, 1, '', 1, 14.5, 0, '', ''],
  ['ไดคัท manual 1', 'DIE', 'P30', 'ใบ', 'หน่วย/ชม.', 600, 1, '', 1, 14.5, 0, 'ไดคัท manual 2, ไดคัท manual 3', ''],
  ['ไดคัท manual 2', 'DIE', 'P31', 'ใบ', 'หน่วย/ชม.', 600, 1, '', 1, 14.5, 0, 'ไดคัท manual 1, ไดคัท manual 3', ''],
  ['ไดคัท manual 3', 'DIE', 'P32', 'ใบ', 'หน่วย/ชม.', 600, 1, '', 1, 14.5, 0, 'ไดคัท manual 1, ไดคัท manual 2', ''],
  ['แกะชิ้นงาน', 'DIE', 'P42', 'ชิ้น', 'หน่วย/ชม.', 1000, 0.3333, '', 1, 14.5, 0, '', 'แกะด้วยคน 1,000 ชิ้น/คน/ชม.'],
  ['เครื่องแกะไดคัท', 'DIE', 'P34', 'ใบพิมพ์', 'หน่วย/ชม.', 8000, 0.3333, '', 3, 14.5, 0, '', ''],
  ['ปะกาว', 'DIE', 'P33', 'ชิ้น', 'หน่วย/ชม.', 10000, 0.3333, '', 4, 14.5, 0, '', 'ใช้ 4 คน'],
  ['พิมพ์ Ondemand size ใหญ่', 'SUP', 'P46', 'งาน', 'วัน (คงที่)', '', '', 1, '', 14.5, 0, '', 'ส่ง Supplier'],
  ['UV/SPOT UV', 'SUP', 'P38', 'งาน', 'วัน (คงที่)', '', '', 1, '', 14.5, 0, '', 'ส่ง Supplier 1 วัน'],
  ['ปั๊มฟอยล์', 'SUP', 'P39', 'งาน', 'วัน (คงที่)', '', '', 1, '', 14.5, 0, '', 'ส่ง Supplier 1 วัน'],
  ['เข้าปกแข็ง+งานจั่วปัง', 'SUP', 'P47', 'เล่ม', 'หน่วย/วัน', 500, '', '', '', 14.5, 0, '', 'Supplier วันละ 500 เล่ม'],
  ['QC', 'QC', 'P36', 'ชิ้น', 'หน่วย/ชม.', 500, '', '', '', 14.5, 0, '', '500 ชิ้น ต่อคน ต่อชั่วโมง'],
  ['ชริ้งค์ฟิล์ม', 'PCK', 'P49', 'ชิ้น', 'หน่วย/ชม.', 400, 0.3333, '', '', 14.5, 0, '', ''],
  ['แพ็คกิ้ง', 'PCK', 'P37', 'ห่อ', 'หน่วย/ชม.', 25, '', '', '', 14.5, 0, '', '25 ห่อ/ชม./คน']
];
/** ค่าเริ่มต้นแผนกรุ่นก่อน — ใช้ตอนอัปเกรดระบบเดิม: ช่องที่ยังเป็นค่าเดิมจะถูกเปลี่ยนเป็นค่าตามโรงงาน (ช่องที่ผู้ใช้แก้เองไม่ถูกแตะ) */
/** จำนวนยกจากชื่อรายการ: "ยก 1-2 · เนื้อใน" = 2 ยก, "ยก 3 · ปก" = 1 ยก */
function sigCount(name) {
  var m = /^ยก(?:ที่)?\s*(\d+)\s*[-–—~]\s*(\d+)/.exec(String(name || '').trim());
  if (m && Number(m[2]) >= Number(m[1]) && Number(m[2]) - Number(m[1]) < 60) return Number(m[2]) - Number(m[1]) + 1;
  return 1;
}
/** หมวดงาน 4 หมวด: ก่อนพิมพ์ / พิมพ์ / หลังพิมพ์ / จัดส่ง-ส่งซัพ */
var PHASE_KEYS = ['pre', 'press', 'post', 'ship'];
/** หมวดงานของแผนก: ใช้ค่าที่ตั้งไว้ ถ้าไม่มีเดาจากรหัสแผนกมาตรฐาน / ฝ่าย / ชนิดงาน */
function deptPhaseKey(d) {
  var v = String(d.phase || '').trim();
  if (PHASE_KEYS.indexOf(v) >= 0) return v;
  var code = String(d.code || '').toUpperCase(), def = null;
  DEFAULT_DEPARTMENTS.forEach(function (x) { if (x.code === code) def = x.phase; });
  if (def) return def;
  var t = String(d.division || '') + ' ' + String(d.name || '');
  if (/จัดส่ง|ขนส่ง|ส่งจ้าง|ส่งซัพ|ภายนอก|sup/i.test(t)) return 'ship';
  if (d.kind === 'plan' || d.kind === 'purchase' || /ก่อนพิมพ์|pre/i.test(t)) return 'pre';
  if (d.kind === 'print' || /ฝ่ายพิมพ์|press/i.test(t)) return 'press';
  return 'post';
}

var OLD_DEFAULT_DEPARTMENTS = {
  PUR: { name: ['จัดซื้อ', 'สั่งกระดาษ / ทำบล็อก (PPC)'], order: 2, subtypes: 'สั่งกระดาษ,สั่งวัสดุอื่นๆ', keywords: ['กระดาษ,รีม,สั่งซื้อ', 'กระดาษ,รีม,สั่งซื้อ,บล็อก,block'] },
  GRA: { name: 'กราฟฟิค', order: 3, subtypes: '', keywords: 'กราฟฟิค,กราฟิก,อาร์ตเวิร์ค,artwork,ไฟล์งาน,ออกแบบ,จัดหน้า' },
  ODM: { name: 'ออดิมา', order: 4, subtypes: '', keywords: 'ออดิมา,ปรู๊ฟ,proof,ดิจิตอล' },
  PLT: { name: 'เพลท', order: 4, subtypes: '', keywords: 'เพลท,เพลต,plate,ctp' },
  PRN: { name: 'พิมพ์', order: 6, subtypes: 'เครื่องพิมพ์ 1,เครื่องพิมพ์ 2,เครื่องพิมพ์ 3,เครื่องพิมพ์ 4,เครื่องพิมพ์ 5', keywords: 'พิมพ์,4 สี,สี่สี,offset' },
  CUT: { name: 'ตัด', order: 7, subtypes: 'ตัดเข้าเครื่อง,ตัดงานสำเร็จ,อื่นๆ', keywords: 'ตัด,ตัดเจียน' },
  FLD: { name: 'พับ', order: 8, subtypes: '', keywords: 'พับ' },
  BND: { name: 'เข้าเล่ม', order: 9, subtypes: 'ไสกาว,เย็บ', keywords: 'เข้าเล่ม,ไสกาว,เย็บมุงหลังคา,เย็บลวด,เย็บ' },
  HCV: { name: 'ปกแข็ง', order: 10, subtypes: 'เย็บกี่หุ้มปกแข็ง,จั่วปัง,เข้าห่วง', keywords: 'ปกแข็ง,เย็บกี่,จั่วปัง,ห่วง' },
  LAM: { name: 'เคลือบ', order: 11, subtypes: 'ลามิเนต,PVC,งานทำมือ,งานนับ', keywords: 'เคลือบ,ลามิเนต,laminate,pvc,ทำมือ,นับ' },
  DIE: { name: 'ไดคัท', order: 12, subtypes: 'ปะกาว,ปั๊มแมนนวล,ปั๊มออโต้', keywords: 'ไดคัท,die cut,diecut,ปะกาว,ปั๊ม' },
  QC: { name: 'QC ตรวจสอบ', order: 13, subtypes: '', keywords: 'qc,ตรวจสอบคุณภาพ' },
  PCK: { name: 'แพ็ค', order: 14, subtypes: '', unit: 'กล่อง', keywords: 'แพ็ค,แพค,บรรจุ,ห่อ' },
  OTH: { name: 'อื่นๆ', order: 15, subtypes: '', keywords: '' }
};
/** รุ่นข้อมูลเครื่องจักร — เพิ่มเลขเมื่อแก้ DEFAULT_MACHINES / DEFAULT_DEPARTMENTS เพื่อให้ระบบเดิมอัปเดตเอง */
var FACTORY_VERSION = '3'; // 3 = แยกแผนกทำบล็อก (BLK) ออกจากจัดซื้อ
var MACHINE_COLS = ['machine', 'dept', 'pcode', 'unit', 'method', 'rate', 'setupHrs', 'minDays', 'minPeople', 'hrsPerDay', 'pmHrs', 'substitutes', 'note'];

/** ป้ายข้อความที่ใช้ค้นหาข้อมูลในใบสั่ง (PDF) — แก้ไขได้ในหน้า "ตั้งค่าการอ่าน PDF" */
var DEFAULT_PARSER = {
  jobNo: 'Job No,JOB NO,Job,เลขที่ใบสั่งผลิต,เลขที่ใบสั่งงาน,เลขที่ใบสั่ง,เลขที่งาน,เลขที่',
  jobName: 'ชื่องาน,Job Name,รายการงาน,ชื่อสินค้า',
  customer: 'ชื่อลูกค้า,ลูกค้า,Customer,ผู้สั่งงาน',
  openDate: 'วันที่เปิดใบสั่ง,วันที่เปิดงาน,วันเปิดใบสั่ง,วันที่สั่ง,วันที่รับงาน,Order Date,วันที่',
  dueDate: 'วันกำหนดส่ง,กำหนดส่งลูกค้า,กำหนดส่ง,วันที่ส่งงาน,วันส่งงาน,วันที่ส่ง,Due Date,Delivery Date',
  qty: 'จำนวนพิมพ์,จำนวนผลิต,ยอดพิมพ์,จำนวนสั่ง,จำนวน,Qty,Quantity',
  size: 'ขนาดสำเร็จ,ขนาดงาน,ขนาด,Size',
  pages: 'จำนวนหน้า,Pages',
  paper: 'กระดาษเนื้อใน,กระดาษปก,กระดาษ,Paper',
  colors: 'จำนวนสี,สีพิมพ์,Colors',
  paperBrands: 'Double A,SCG,IK,Idea,APP,Sun Paper,Hansol,Chenming,Green Read,Advance,Nippon,Oji'
};

/** ค่าตั้งเพิ่มเติม (จัดคิวอัตโนมัติ / รถส่งของ / อีเมล / คลังงานเก่า) — แก้ได้ที่หน้า "ตั้งค่าระบบงาน" */
var OPTION_DEFAULTS = {
  schedDayHrs: '8', schedDefHrs: '4', schedDryDays: '1', schedPaperDays: '3', schedSupDays: '3',
  trucks: 'คัน 1,คัน 2,คัน 3', truckPallets: '12', truckKg: '5000', truckHrs: '8',
  dlSlots: 'เช้า (8:00–12:00),บ่าย (13:00–17:00),ทั้งวัน,ตามนัด', dlPlaces: 'ที่อยู่ลูกค้า,ลูกค้ารับเองที่โรงงาน,ส่งขนส่งเอกชน,อื่นๆ (ระบุที่อยู่)',
  mailOn: '', mailPpcTo: '', mailPpcHour: '9', mailAccTo: '', mailAccCc: '', mailAccHour: '10',
  archiveDays: '30'
};

/** รุ่นโมเดล Gemini เริ่มต้น (เปลี่ยนได้ในหน้าตั้งค่า AI) */
var DEFAULT_AI_MODEL = 'gemini-2.5-flash';

function createCore(store) {
  var SESSION_DAYS = 7;

  // ---------- helpers ----------
  function nowIso() { return new Date().toISOString(); }
  function num(v) {
    if (v === null || v === undefined || v === '') return 0;
    var n = Number(String(v).replace(/,/g, ''));
    return isFinite(n) ? n : 0;
  }
  function str(v) { return v === null || v === undefined ? '' : String(v).trim(); }
  function fail(msg) { throw new Error(msg); }
  function byKey(list, key) { var m = {}; list.forEach(function (x) { m[x[key]] = x; }); return m; }
  function pick(obj, cols) { var o = {}; cols.forEach(function (c) { o[c] = obj[c]; }); return o; }
  function publicUser(u) {
    return { username: u.username, displayName: u.displayName, dept: u.dept, role: u.role, status: u.status, createdAt: u.createdAt, approvedBy: u.approvedBy };
  }
  function hashPw(pw, salt) { return store.hash(salt + '|' + pw); }

  /** ภาษาในเอกสารพิมพ์ของแผนก: th / en / my (พม่า) — เรียงตามลำดับนี้ อย่างน้อย 1 ภาษา */
  function normLangs(v) {
    var a = (Array.isArray(v) ? v : str(v).split(/[,\s]+/)).map(function (x) { return str(x).toLowerCase(); });
    var out = ['th', 'en', 'my'].filter(function (k) { return a.indexOf(k) >= 0; });
    return (out.length ? out : ['th']).join(',');
  }
  function departments() {
    var list = store.read('Departments').map(function (d) {
      return {
        code: str(d.code), name: str(d.name), order: num(d.order), kind: str(d.kind) || 'general',
        subtypes: str(d.subtypes), unit: str(d.unit), sigLabel: str(d.sigLabel), keywords: str(d.keywords),
        color: str(d.color) || '#64748b', active: str(d.active) !== 'FALSE' && d.active !== false,
        division: str(d.division), headcount: num(d.headcount) || '', phase: deptPhaseKey(d), langs: normLangs(d.langs),
        waitPaper: str(d.waitPaper) === '' ? str(d.code) === 'CUT' : /^(true|1|yes)$/i.test(str(d.waitPaper))
      };
    });
    list.sort(function (a, b) { return a.order - b.order; });
    return list;
  }

  function settings() {
    var s = {};
    Object.keys(DEFAULT_PARSER).forEach(function (k) { s[k] = DEFAULT_PARSER[k]; });
    Object.keys(OPTION_DEFAULTS).forEach(function (k) { s[k] = OPTION_DEFAULTS[k]; });
    store.read('Settings').forEach(function (r) { if (r.key) s[r.key] = str(r.value); });
    return s;
  }

  function ensureSeed() {
    if (store.read('Departments').length === 0) {
      DEFAULT_DEPARTMENTS.forEach(function (d) {
        var o = pick(d, SCHEMA.Departments); o.active = 'TRUE'; store.insert('Departments', o);
      });
      if (store.read('Machines').length === 0) replaceAll('Machines', defaultMachines());
    }
    migrateFactory();
    if (store.read('Users').length === 0) {
      var salt = store.uuid();
      store.insert('Users', {
        username: 'admin', passHash: hashPw('admin1234', salt), salt: salt, displayName: 'ผู้ดูแลระบบ (PPC)',
        dept: 'PPC', role: 'admin', status: 'approved', createdAt: nowIso(), approvedBy: 'system'
      });
    }
  }


  function splitList(v) { return str(v).split(',').map(function (x) { return x.trim(); }).filter(Boolean); }
  /** ชื่อเครื่องที่ระบบรู้จัก (ค่าเริ่มต้นรุ่นเก่า + ค่าตามโรงงาน + ที่นำเข้าไว้) — ตัวที่ไม่อยู่ในนี้ถือว่าผู้ใช้เพิ่มเอง จะเก็บไว้ */
  function knownSubtypes() {
    var k = {};
    Object.keys(OLD_DEFAULT_DEPARTMENTS).forEach(function (c) { splitList(OLD_DEFAULT_DEPARTMENTS[c].subtypes).forEach(function (x) { k[x] = 1; }); });
    DEFAULT_MACHINES.forEach(function (m) { k[m[0]] = 1; });
    store.read('Machines').forEach(function (m) { if (str(m.machine)) k[str(m.machine)] = 1; });
    return k;
  }
  /** ตัวเลือกเครื่องของแผนก = เครื่องตามไฟล์โรงงาน (ชื่อใหม่) + ตัวที่ผู้ใช้เพิ่มเอง */
  function mergeSubtypes(current, machinesOfDept, known) {
    var out = machinesOfDept.slice();
    splitList(current).forEach(function (x) { if (!known[x] && out.indexOf(x) < 0) out.push(x); });
    return out.join(',');
  }
  /**
   * อัปเกรดระบบที่ติดตั้งไว้ก่อน: เพิ่มแผนก/เครื่องจักรที่ยังไม่มี, เปลี่ยนชื่อเครื่องเป็นชื่อตามโรงงาน
   * (ทำครั้งเดียวต่อรุ่น FACTORY_VERSION — ระบบที่เคยนำเข้าจากชีตแล้วจะไม่ถูกแทนด้วยค่ามาตรฐาน)
   */
  function migrateFactory() {
    var ver = '';
    store.read('Settings').forEach(function (r) { if (r.key === 'factoryVersion') ver = str(r.value); });
    if (ver === FACTORY_VERSION) return;
    var fromSheet = store.read('Settings').some(function (r) { return r.key === 'factorySheetId' && str(r.value); });
    var known = knownSubtypes(), existing = byKey(store.read('Departments'), 'code');
    var mByDept = {};
    var mlist = fromSheet && store.read('Machines').length ? machines() : defaultMachines();
    mlist.forEach(function (m) { if (m.dept === 'PUR' && isBlockMachine(m.machine)) m.dept = 'BLK'; });
    mlist.forEach(function (m) { (mByDept[m.dept] = mByDept[m.dept] || []).push(m.machine); });
    DEFAULT_DEPARTMENTS.forEach(function (d) {
      var cur = existing[d.code];
      if (!cur) { var o = pick(d, SCHEMA.Departments); o.subtypes = (mByDept[d.code] || []).join(','); o.active = 'TRUE'; store.insert('Departments', o); return; }
      var old = OLD_DEFAULT_DEPARTMENTS[d.code] || {}, p = {};
      ['name', 'keywords', 'unit'].forEach(function (k) {
        if (old[k] === undefined || str(cur[k]) === str(d[k])) return;
        if ([].concat(old[k]).some(function (v) { return str(cur[k]) === str(v); })) p[k] = d[k];
      });
      if (old.order !== undefined && num(cur.order) === old.order) p.order = d.order;
      if (!str(cur.division) && d.division) p.division = d.division;
      if (!str(cur.headcount) && d.headcount !== '') p.headcount = d.headcount;
      var subs = mergeSubtypes(cur.subtypes, mByDept[d.code] || [], known);
      if (subs !== str(cur.subtypes)) p.subtypes = subs;
      if (Object.keys(p).length) store.update('Departments', 'code', d.code, p);
    });
    replaceAll('Machines', mlist.map(function (m) {
      var o = {}; SCHEMA.Machines.forEach(function (k) { o[k] = m[k] === undefined ? '' : m[k]; }); o.active = 'TRUE'; return o;
    }));
    if (store.read('Settings').some(function (r) { return r.key === 'factoryVersion'; })) store.update('Settings', 'key', 'factoryVersion', { value: FACTORY_VERSION });
    else store.insert('Settings', { key: 'factoryVersion', value: FACTORY_VERSION });
  }

  /** เขียนทับทั้งตาราง (ใช้ตอนนำเข้าข้อมูลจำนวนมาก) */
  function replaceAll(table, rows) {
    if (store.replaceAll) return store.replaceAll(table, rows);
    var key = SCHEMA[table][0];
    store.read(table).slice().forEach(function (r) { store.remove(table, key, r[key]); });
    rows.forEach(function (r) { store.insert(table, r); });
  }
  function defaultMachines() {
    return DEFAULT_MACHINES.map(function (m) {
      var o = { active: 'TRUE' }; MACHINE_COLS.forEach(function (c, i) { o[c] = m[i]; }); return o;
    });
  }
  function machines() {
    return store.read('Machines').map(function (m) {
      var o = {}; SCHEMA.Machines.forEach(function (c) { o[c] = m[c]; });
      o.machine = str(o.machine); o.dept = str(o.dept); o.active = str(o.active) !== 'FALSE';
      ['rate', 'setupHrs', 'minDays', 'minPeople', 'hrsPerDay', 'pmHrs'].forEach(function (c) { o[c] = str(o[c]) === '' ? '' : num(o[c]); });
      return o;
    }).filter(function (m) { return m.machine; });
  }
  function staffList() {
    return store.read('Staff').map(function (r) {
      var o = {}; SCHEMA.Staff.forEach(function (c) { o[c] = str(r[c]); });
      o.active = o.active !== 'FALSE'; return o;
    }).filter(function (r) { return r.empId || r.name; });
  }
  function staffCount() {
    var c = {};
    staffList().forEach(function (p) { if (p.active) c[p.dept] = (c[p.dept] || 0) + 1; });
    return c;
  }

  function auth(token, opts) {
    opts = opts || {};
    if (!token) fail('กรุณาเข้าสู่ระบบ');
    var sess = store.read('Sessions').filter(function (s) { return s.token === token; })[0];
    if (!sess || new Date(sess.expiresAt).getTime() < Date.now()) fail('SESSION_EXPIRED');
    var user = store.read('Users').filter(function (u) { return u.username === sess.username; })[0];
    if (!user || user.status !== 'approved') fail('SESSION_EXPIRED');
    if (opts.admin && user.role !== 'admin') fail('เฉพาะผู้ดูแลระบบ (PPC) เท่านั้น');
    return user;
  }

  function canWorkDept(user, dept) { return user.role === 'admin' || user.dept === dept; }

  /**
   * รายการย่อยของขั้นตอน (เก็บเป็น JSON ในคอลัมน์ items) เช่น แผนกพิมพ์ = 1 รายการต่อ 1 ยก, เพลท = นับเป็นกรอบ
   * { name, target (ยอดดีที่ต้องได้), allow (เผื่อเสีย), sheets (แผ่นพิมพ์), after (เผื่อหลัง), unit, info, good, waste, done }
   */
  var PLAN_ITEM_KEYS = ['plan', 'ps', 'pe', 'hrs', 'part', 'prev', 'prevEnd'];
  function normItems(v) {
    var list = v;
    if (typeof v === 'string') { try { list = v ? JSON.parse(v) : []; } catch (e) { list = []; } }
    if (!Array.isArray(list)) return [];
    return list.filter(function (it) { return it && str(it.name); }).map(function (it) {
      var o = {
        name: str(it.name).slice(0, 200), target: num(it.target), allow: num(it.allow), sheets: num(it.sheets), after: num(it.after),
        unit: str(it.unit).slice(0, 20), info: str(it.info).slice(0, 500), good: num(it.good), waste: num(it.waste),
        done: it.done === true || it.done === 'true'
      };
      // งานพิมพ์: สีหน้า/หลัง + ลักษณะการพิมพ์ · เพลท: จำนวนแผ่นเพลท (สีละ 1 แผ่น) + ชื่อสีของกรอบ
      if (str(it.fb)) o.fb = str(it.fb).slice(0, 20);
      if (str(it.style)) o.style = str(it.style).slice(0, 80);
      if (num(it.plates)) o.plates = num(it.plates);
      if (str(it.colors)) o.colors = str(it.colors).slice(0, 80);
      // แผนจากชีตแผนผลิต: วันที่ทำ (plan) · วันเริ่ม/วันเสร็จจากตารางเวลา (ps/pe) · ชม. · ชิ้นส่วน · ขั้นก่อนหน้า (+ วันเสร็จ ถ้ายังไม่เสร็จ)
      PLAN_ITEM_KEYS.forEach(function (k) {
        var v = it[k]; if (v === undefined || v === null || v === '') return;
        if (k === 'hrs') { if (num(v)) o.hrs = Math.round(num(v) * 100) / 100; }
        else if (/^(plan|ps|pe|prevEnd)$/.test(k)) { if (/^\d{4}-\d\d-\d\d$/.test(str(v))) o[k] = str(v); }
        else o[k] = str(v).slice(0, 120);
      });
      return o;
    });
  }

  function normStep(s) {
    return {
      items: normItems(s.items),
      stepId: str(s.stepId), jobId: str(s.jobId), seq: num(s.seq), dept: str(s.dept), subtype: str(s.subtype),
      detail: str(s.detail), unit: str(s.unit), targetQty: num(s.targetQty), targetSigs: num(s.targetSigs),
      wasteAllow: num(s.wasteAllow), paperType: str(s.paperType), paperBrand: str(s.paperBrand),
      paperSize: str(s.paperSize), reams: num(s.reams), status: str(s.status) || 'pending',
      goodQty: num(s.goodQty), wasteQty: num(s.wasteQty), doneSigs: num(s.doneSigs), assignee: str(s.assignee),
      startedAt: str(s.startedAt), finishedAt: str(s.finishedAt), updatedAt: str(s.updatedAt),
      planStart: ymd(s.planStart), planEnd: ymd(s.planEnd), planHrs: num(s.planHrs), planAuto: str(s.planAuto) === '1' ? '1' : '',
      colorAppt: ymdhm(s.colorAppt), colorNote: str(s.colorNote).slice(0, 200)
    };
  }
  /** วันเวลานัด yyyy-mm-ddTHH:MM (หรือเฉพาะวันที่) */
  function ymdhm(v) { v = str(v).replace(' ', 'T'); var m = v.match(/^(\d{4}-\d\d-\d\d)(T\d\d:\d\d)?/); return m ? m[1] + (m[2] || '') : ''; }
  /** วันที่ผลิตตามแผน (yyyy-mm-dd) — ค่าอื่นถือว่าไม่ระบุ */
  function ymd(v) { v = str(v); return /^\d{4}-\d\d-\d\d$/.test(v) ? v : ''; }
  /** วันผลิตของขั้นตอน: ใส่วันเดียว = ทำวันนั้น · วันจบก่อนวันเริ่ม = สลับให้ */
  function planDates(s) {
    var a = ymd(s.planStart), b = ymd(s.planEnd);
    if (!a) a = b; if (!b) b = a;
    if (a > b) { var t = a; a = b; b = t; }
    return { planStart: a, planEnd: b === a ? '' : b, planHrs: Math.max(0, Math.round(num(s.planHrs) * 100) / 100) || '' };
  }
  function normJob(j, withRaw) {
    var o = {};
    SCHEMA.Jobs.forEach(function (c) { o[c] = str(j[c]); });
    o.qty = num(j.qty);
    o.archived = o.archived === '1' ? '1' : '';
    if (!withRaw) delete o.rawText;
    return o;
  }

  /**
   * แผนกที่ไม่ต้องรอ: ขั้นตอนถัดไปเริ่มได้เลยโดยไม่ต้องรอแผนกนี้เสร็จ (จัดซื้อ / สั่งกระดาษ) — แสดงสถานะกระดาษแทน
   * ยกเว้นแผนกที่ตั้ง "รอกระดาษ" (ค่าเริ่มต้น = ตัด) ต้องรอจัดซื้อเสร็จก่อน → อยู่ใน งานที่จะเข้ามา
   */
  function noWaitDepts() {
    var m = { __wp: {} };
    departments().forEach(function (d) { if (d.kind === 'purchase') m[d.code] = true; if (d.waitPaper) m.__wp[d.code] = true; });
    return m;
  }
  /** สถานะกระดาษของงาน (จากขั้นจัดซื้อ): none = ยังไม่เข้า · part = เข้าแล้วไม่ครบ · ok = ครบ */
  function paperState(steps, nw) {
    var P = steps.filter(function (o) { return nw[o.dept] && o.status !== 'skipped'; });
    if (!P.length) return null;
    var need = 0, got = 0, done = true;
    P.forEach(function (o) { need += num(o.targetQty); got += num(o.goodQty); if (o.status !== 'done') done = false; });
    return { need: need, got: got, unit: P[0].unit || 'รีม', done: done, st: done || (need > 0 && got >= need) ? 'ok' : got > 0 ? 'part' : 'none' };
  }
  /** คำนวณสถานะของแต่ละขั้นตอน: upcoming (รอขั้นก่อนหน้า) / ready / in_progress / done / skipped */
  function annotate(steps, nw) {
    nw = nw || noWaitDepts();
    steps.sort(function (a, b) { return a.seq - b.seq; });
    steps.forEach(function (s) {
      var wp = nw.__wp && nw.__wp[s.dept];
      var blockers = steps.filter(function (o) {
        return o.seq < s.seq && o.status !== 'done' && o.status !== 'skipped' && (!nw[o.dept] || wp);
      });
      s.waitingFor = blockers.map(function (o) { return o.dept; });
      if (s.status === 'done' || s.status === 'skipped' || s.status === 'in_progress') s.stage = s.status;
      else s.stage = blockers.length ? 'upcoming' : 'ready';
    });
    var pp = paperState(steps, nw);
    steps.forEach(function (s) { s.paper = pp && !nw[s.dept] ? pp : null; });
    // งานเดียวกันมีหลายขั้นในแผนกเดียว: ขั้นหลังที่ยังรอ นับเป็นงานเดียวกับขั้นแรก (ไม่ขึ้นซ้ำใน งานที่จะเข้ามา)
    steps.forEach(function (s, i) {
      s.dupWait = s.stage === 'upcoming' && steps.some(function (o, k) {
        return o !== s && o.dept === s.dept && o.status !== 'done' && o.status !== 'skipped' && (o.seq < s.seq || (o.seq === s.seq && k < i));
      });
    });
    return steps;
  }

  function stepsByJob() {
    var map = {};
    store.read('Steps').forEach(function (r) {
      var s = normStep(r);
      (map[s.jobId] = map[s.jobId] || []).push(s);
    });
    var nw = noWaitDepts();
    Object.keys(map).forEach(function (k) { annotate(map[k], nw); });
    return map;
  }

  function addLog(user, step, action, good, waste, sigs, note, item) {
    store.insert('Logs', {
      logId: store.uuid(), stepId: step.stepId, jobId: step.jobId, dept: step.dept, username: user.username,
      at: nowIso(), action: action, good: good || 0, waste: waste || 0, sigs: sigs || 0, note: note || '', item: item || ''
    });
  }

  /** เติมขั้น "จัดส่ง" (DLV) เป็นลำดับสุดท้าย ถ้างานยังไม่มี */
  function withDeliveryStep(steps, deptByCode) {
    var dl = deptByCode.DLV;
    if (!dl || !dl.active || !steps.length || steps.some(function (s) { return str(s.dept) === 'DLV'; })) return steps;
    var max = steps.reduce(function (a, s, i) { return Math.max(a, num(s.seq) || i + 1); }, 0);
    return steps.concat([{ seq: max + 1, dept: 'DLV', unit: dl.unit || 'งาน', detail: 'ส่งงานให้ลูกค้า' }]);
  }
  /** งานที่ยังเปิดอยู่แต่ไม่มีขั้นจัดส่ง */
  function jobsWithoutDelivery() {
    var steps = stepsByJob();
    return store.read('Jobs').filter(function (j) {
      return ['planning', 'active', 'hold'].indexOf(str(j.status)) >= 0 && (steps[j.jobId] || []).length && !(steps[j.jobId] || []).some(function (s) { return s.dept === 'DLV'; });
    });
  }
  function refreshJobStatus(jobId) {
    var job = store.read('Jobs').filter(function (j) { return j.jobId === jobId; })[0];
    if (!job || job.status === 'cancelled' || job.status === 'hold' || job.status === 'planning') return;
    var steps = store.read('Steps').filter(function (s) { return s.jobId === jobId; });
    var allDone = steps.length > 0 && steps.every(function (s) { return s.status === 'done' || s.status === 'skipped'; });
    var status = allDone ? 'completed' : 'active';
    if (job.status !== status) store.update('Jobs', 'jobId', jobId, { status: status, updatedAt: nowIso() });
  }

  function getStepForUser(user, stepId) {
    var r = store.read('Steps').filter(function (s) { return s.stepId === stepId; })[0];
    if (!r) fail('ไม่พบขั้นตอนงานนี้');
    var s = normStep(r);
    if (!canWorkDept(user, s.dept)) fail('ขั้นตอนนี้ไม่ใช่ของแผนกคุณ');
    var jb = store.read('Jobs').filter(function (j) { return j.jobId === s.jobId; })[0];
    if (jb && jb.status === 'planning') fail('งานนี้ยังไม่ลงแผนผลิต — PPC ต้องกด "ลงแผน ส่งเข้าแผนก" ก่อน');
    var all = stepsByJob()[s.jobId] || [];
    return all.filter(function (x) { return x.stepId === stepId; })[0];
  }

  // ---------- API ----------
  var api = {};

  api._setup = function () { ensureSeed(); return 'ok'; };

  api.register = function (data) {
    ensureSeed();
    var username = str(data && data.username).toLowerCase();
    var password = str(data && data.password);
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) fail('ชื่อผู้ใช้ต้องเป็นภาษาอังกฤษ/ตัวเลข 3-30 ตัวอักษร');
    if (password.length < 4) fail('รหัสผ่านต้องยาวอย่างน้อย 4 ตัวอักษร');
    if (!str(data.displayName)) fail('กรุณากรอกชื่อที่แสดง');
    var deptCodes = departments().map(function (d) { return d.code; });
    if (deptCodes.indexOf(str(data.dept)) < 0) fail('กรุณาเลือกแผนก');
    if (store.read('Users').some(function (u) { return String(u.username).toLowerCase() === username; })) fail('ชื่อผู้ใช้นี้ถูกใช้แล้ว');
    var salt = store.uuid();
    store.insert('Users', {
      username: username, passHash: hashPw(password, salt), salt: salt, displayName: str(data.displayName),
      dept: str(data.dept), role: 'user', status: 'pending', createdAt: nowIso(), approvedBy: ''
    });
    return { ok: true, message: 'ลงทะเบียนแล้ว รอผู้ดูแลระบบอนุมัติก่อนเข้าใช้งาน' };
  };

  /** dept (ไม่บังคับ) = แผนกที่เลือกในหน้าเข้าสู่ระบบ — บัญชีพนักงานต้องอยู่แผนกนั้น (admin เข้าได้ทุกแผนก) */
  api.login = function (username, password, dept) {
    ensureSeed();
    username = str(username).toLowerCase();
    var u = store.read('Users').filter(function (x) { return String(x.username).toLowerCase() === username; })[0];
    if (!u || u.passHash !== hashPw(str(password), u.salt)) fail('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
    if (u.status === 'pending') fail('บัญชีของคุณรอการอนุมัติจากผู้ดูแลระบบ');
    if (u.status !== 'approved') fail('บัญชีของคุณถูกระงับ กรุณาติดต่อผู้ดูแลระบบ');
    if (str(dept) && u.role !== 'admin' && str(dept) !== str(u.dept)) {
      var dm = byKey(departments(), 'code');
      fail('บัญชีนี้อยู่แผนก ' + ((dm[u.dept] && dm[u.dept].name) || u.dept) + ' — กรุณาเลือกแผนกให้ถูกต้อง');
    }
    // ล้าง session หมดอายุ
    store.read('Sessions').filter(function (s) { return new Date(s.expiresAt).getTime() < Date.now(); })
      .forEach(function (s) { store.remove('Sessions', 'token', s.token); });
    var token = store.uuid() + store.uuid();
    store.insert('Sessions', { token: token, username: u.username, expiresAt: new Date(Date.now() + SESSION_DAYS * 864e5).toISOString() });
    return { token: token, user: publicUser(u), defaultPassword: u.username === 'admin' && str(password) === 'admin1234' };
  };

  api.logout = function (token) { store.remove('Sessions', 'token', token); return true; };

  api.registerInfo = function () {
    ensureSeed();
    return { departments: departments().filter(function (d) { return d.active; }).map(function (d) {
      return { code: d.code, name: d.name, color: d.color, division: d.division, kind: d.kind, order: d.order, phase: d.phase };
    }) };
  };

  api.bootstrap = function (token) {
    var u = auth(token);
    ensureSeed();
    var ai = aiConfig();
    var planning = u.role === 'admin' ? store.read('Jobs').filter(function (j) { return j.status === 'planning'; }).length : 0;
    var st = settings();
    if (u.role !== 'admin') Object.keys(st).forEach(function (k) { if (k === 'factorySheetId' || /^mail/.test(k)) delete st[k]; });
    // บัญชีที่ยังใช้รหัสผ่านเริ่มต้น/บัญชีทดลอง (1234, admin1234) — แจ้งเตือน PPC
    var weak = u.role !== 'admin' ? [] : store.read('Users').filter(function (x) {
      return str(x.status) === 'approved' && ['1234', 'admin1234'].some(function (pw) { return x.passHash === hashPw(pw, x.salt); });
    }).map(function (x) { return x.username; });
    return { user: publicUser(u), departments: departments(), settings: st, weakUsers: weak, holidays: holidayMap(), ai: { enabled: !!ai.key, model: ai.model }, planningJobs: planning, staffCount: staffCount(), appVersion: APP_VERSION };
  };

  api.changePassword = function (token, oldPw, newPw) {
    var u = auth(token);
    if (u.passHash !== hashPw(str(oldPw), u.salt)) fail('รหัสผ่านเดิมไม่ถูกต้อง');
    if (str(newPw).length < 4) fail('รหัสผ่านใหม่ต้องยาวอย่างน้อย 4 ตัวอักษร');
    var salt = store.uuid();
    store.update('Users', 'username', u.username, { salt: salt, passHash: hashPw(str(newPw), salt) });
    // เปลี่ยนรหัสแล้ว: ออกจากระบบทุกเครื่องอื่น (เหลือเครื่องที่ใช้อยู่)
    revokeSessions(u.username, token);
    return true;
  };
  function revokeSessions(username, keep) {
    store.read('Sessions').filter(function (s) { return s.username === username && s.token !== keep; })
      .forEach(function (s) { store.remove('Sessions', 'token', s.token); });
  }

  // ----- ผู้ใช้ (admin) -----
  api.listUsers = function (token) {
    auth(token, { admin: true });
    return store.read('Users').map(publicUser);
  };

  api.updateUser = function (token, username, patch) {
    var admin = auth(token, { admin: true });
    var u = store.read('Users').filter(function (x) { return x.username === username; })[0];
    if (!u) fail('ไม่พบผู้ใช้');
    var p = {};
    if (patch.status) {
      if (['approved', 'pending', 'rejected'].indexOf(patch.status) < 0) fail('สถานะไม่ถูกต้อง');
      if (username === admin.username && patch.status !== 'approved') fail('ไม่สามารถระงับบัญชีตัวเองได้');
      p.status = patch.status; p.approvedBy = admin.username;
    }
    if (patch.role) {
      if (username === admin.username && patch.role !== 'admin') fail('ไม่สามารถลดสิทธิ์ตัวเองได้');
      p.role = patch.role === 'admin' ? 'admin' : 'user';
    }
    if (patch.dept) p.dept = patch.dept;
    if (patch.displayName) p.displayName = patch.displayName;
    if (patch.resetPassword) {
      var salt = store.uuid(); p.salt = salt; p.passHash = hashPw(str(patch.resetPassword), salt);
    }
    store.update('Users', 'username', username, p);
    // ระงับบัญชี / ตั้งรหัสใหม่ / เปลี่ยนสิทธิ์-แผนก → ต้องเข้าสู่ระบบใหม่
    if ((p.status && p.status !== 'approved') || p.passHash || (p.role && p.role !== u.role) || (p.dept && p.dept !== u.dept)) revokeSessions(username, username === admin.username ? token : '');
    return true;
  };

  api.deleteUser = function (token, username) {
    var admin = auth(token, { admin: true });
    if (username === admin.username) fail('ไม่สามารถลบบัญชีตัวเองได้');
    store.remove('Users', 'username', username);
    store.read('Sessions').filter(function (s) { return s.username === username; })
      .forEach(function (s) { store.remove('Sessions', 'token', s.token); });
    return true;
  };

  // ----- แผนก & ตั้งค่า (admin) -----
  api.saveDepartments = function (token, list) {
    auth(token, { admin: true });
    var seen = {};
    list.forEach(function (d) {
      d.code = str(d.code).toUpperCase();
      if (!/^[A-Z0-9_]{2,10}$/.test(d.code)) fail('รหัสแผนกต้องเป็น A-Z/0-9 2-10 ตัว: ' + d.code);
      if (seen[d.code]) fail('รหัสแผนกซ้ำ: ' + d.code);
      if (!str(d.name)) fail('กรุณาตั้งชื่อแผนก ' + d.code);
      seen[d.code] = true;
    });
    var existing = byKey(store.read('Departments'), 'code');
    list.forEach(function (d) {
      var row = {
        code: d.code, name: str(d.name), order: num(d.order), kind: str(d.kind) || 'general', subtypes: str(d.subtypes),
        unit: str(d.unit), sigLabel: str(d.sigLabel), keywords: str(d.keywords), color: str(d.color) || '#64748b',
        active: d.active === false || d.active === 'FALSE' ? 'FALSE' : 'TRUE', division: str(d.division), headcount: num(d.headcount) || '',
        phase: PHASE_KEYS.indexOf(str(d.phase)) >= 0 ? str(d.phase) : ''
      };
      if (d.langs !== undefined) row.langs = normLangs(d.langs);
      if (d.waitPaper !== undefined) row.waitPaper = d.waitPaper === true || /^(true|1)$/i.test(str(d.waitPaper)) ? 'TRUE' : 'FALSE';
      if (existing[d.code]) store.update('Departments', 'code', d.code, row); else store.insert('Departments', row);
    });
    // แผนกที่ถูกลบออกจากรายการ -> ปิดการใช้งาน (ไม่ลบเพื่อเก็บประวัติ)
    Object.keys(existing).forEach(function (c) {
      if (!seen[c]) store.update('Departments', 'code', c, { active: 'FALSE' });
    });
    return departments();
  };


  // ----- เครื่องจักร & พนักงาน (นำเข้าจากชีตแผนผลิต) -----
  function factoryInfo() {
    var st = settings();
    return {
      machines: machines(), staff: staffList(), departments: departments(),
      source: st.factorySheetId || '', importedAt: st.factoryImportedAt || '', importNote: st.factoryImportNote || ''
    };
  }
  function setSetting(k, v) {
    if (store.read('Settings').some(function (r) { return r.key === k; })) store.update('Settings', 'key', k, { value: v });
    else store.insert('Settings', { key: k, value: v });
  }
  /** แปลงชื่อแผนกในชีตแผนผลิต -> รหัสแผนก (สร้างแผนกใหม่ถ้ายังไม่มี) */
  function deptResolver() {
    var list = store.read('Departments'), created = [];
    function find(name, forMachine) {
      name = str(name).replace(/\s+/g, ' ');
      if (!name) return '';
      if (forMachine && name === 'PPC') return isBlockMachine(forMachine) ? 'BLK' : 'PUR';
      if (FACTORY_DEPT_ALIASES[name]) return FACTORY_DEPT_ALIASES[name];
      var hit = list.filter(function (d) { return str(d.name) === name || str(d.code).toUpperCase() === name.toUpperCase(); })[0] ||
        list.filter(function (d) { return str(d.name).indexOf(name) >= 0; })[0];
      if (hit) return str(hit.code);
      var codes = byKey(list, 'code'), i = 1, code;
      do { code = 'D' + ('0' + i).slice(-2); i++; } while (codes[code]);
      var row = { code: code, name: name, order: 50 + list.length, kind: 'general', subtypes: '', unit: 'ชิ้น', sigLabel: '', keywords: name, color: '#64748b', active: 'TRUE' };
      store.insert('Departments', row); list.push(row); created.push(name);
      return code;
    }
    return { find: find, created: created };
  }
  /**
   * ใช้ข้อมูลเครื่องจักร/คน กับตาราง Departments, Machines, Staff
   * data: { machines:[{machine,dept,...}], staff:[...]|null, headcount:{code:n}|null, division:{code:ฝ่าย}, names:{code:ชื่อในชีต} }
   */
  function applyFactory(data) {
    var defs = byKey(DEFAULT_DEPARTMENTS, 'code');
    var existing = byKey(store.read('Departments'), 'code');
    var used = {};
    data.machines.forEach(function (m) { used[m.dept] = 1; });
    (data.staff || []).forEach(function (p) { used[p.dept] = 1; });
    Object.keys(data.headcount || {}).forEach(function (c) { used[c] = 1; });
    Object.keys(used).forEach(function (c) {
      if (!c || existing[c]) return;
      var d = defs[c] || { code: c, name: (data.names || {})[c] || c, order: 50, kind: 'general', unit: 'ชิ้น', color: '#64748b' };
      var o = pick(d, SCHEMA.Departments); o.active = 'TRUE'; store.insert('Departments', o); existing[c] = o;
    });
    // เครื่องจักรของแต่ละแผนก = ตัวเลือก "เครื่อง/ประเภทงาน" ของแผนกนั้น
    var subs = {}, known = knownSubtypes();
    data.machines.forEach(function (m) { (subs[m.dept] = subs[m.dept] || []).push(m.machine); });
    Object.keys(existing).forEach(function (c) {
      var p = {};
      var ns = mergeSubtypes(existing[c].subtypes, subs[c] || [], known);
      if (ns !== str(existing[c].subtypes)) p.subtypes = ns;
      if (data.headcount && data.headcount[c] !== undefined) p.headcount = data.headcount[c];
      if (data.division && data.division[c]) p.division = data.division[c];
      if (data.names && data.names[c] && c !== 'PPC' && c !== 'PUR' && c !== 'BLK') p.name = data.names[c] === 'คุณภาพ' ? 'คุณภาพ (QC)' : data.names[c];
      if (str(existing[c].active) === 'FALSE' && (subs[c] || (data.headcount && data.headcount[c]))) p.active = 'TRUE';
      if (Object.keys(p).length) store.update('Departments', 'code', c, p);
    });
    replaceAll('Machines', data.machines.map(function (m) {
      var o = {}; SCHEMA.Machines.forEach(function (k) { o[k] = m[k] === undefined || m[k] === null ? '' : m[k]; }); o.active = 'TRUE'; return o;
    }));
    var st = { added: 0, updated: 0, left: 0 };
    if (data.staff) {
      var old = byKey(staffList(), 'empId'), seen = {}, now = nowIso(), rows = [];
      data.staff.forEach(function (p) {
        if (seen[p.empId]) return; seen[p.empId] = 1;
        if (old[p.empId]) st.updated++; else st.added++;
        rows.push({ empId: p.empId, name: p.name, dept: p.dept, group: p.group || '', division: p.division || '', shift: p.shift || '', active: 'TRUE', updatedAt: now });
      });
      Object.keys(old).forEach(function (id) {
        if (seen[id]) return;
        var o = old[id]; if (o.active) st.left++;
        rows.push({ empId: o.empId, name: o.name, dept: o.dept, group: o.group, division: o.division, shift: o.shift, active: 'FALSE', updatedAt: o.active ? now : o.updatedAt });
      });
      replaceAll('Staff', rows);
    }
    return st;
  }

  api.factory = function (token) { auth(token, { admin: true }); ensureSeed(); return factoryInfo(); };

  /** ใช้ข้อมูลเครื่องจักรมาตรฐานของโรงงาน (ไม่ต้องเชื่อมชีต) — สำหรับระบบที่ติดตั้งไว้ก่อนแล้ว */
  api.applyFactoryDefaults = function (token) {
    auth(token, { admin: true });
    var hc = {}, dv = {};
    DEFAULT_DEPARTMENTS.forEach(function (d) { if (d.headcount !== '') hc[d.code] = d.headcount; if (d.division) dv[d.code] = d.division; });
    applyFactory({ machines: defaultMachines(), staff: null, headcount: hc, division: dv });
    setSetting('factoryImportedAt', nowIso()); setSetting('factoryImportNote', 'ข้อมูลมาตรฐาน (ในระบบ)');
    return factoryInfo();
  };

  function J2(a, b) { return [str(a), str(b)].filter(Boolean).join(' · '); }
  function fmtRateTxt(p) { return str(p.rate).replace(/\.$/, '') + ' ' + str(p.unit) + (p.method === 'หน่วย/ชม.' ? '/ชม.' : ' (' + str(p.method) + ')'); }
  /** แปลงตาราง 2 มิติจากชีต -> หาแถวหัวตาราง แล้วคืนฟังก์ชันอ่านค่าตามชื่อคอลัมน์ */
  function sheetTable(values, must) {
    values = values || [];
    function head(v) { return str(v).split('\n')[0].replace(/[▼]/g, '').trim(); }
    for (var i = 0; i < Math.min(values.length, 15); i++) {
      var h = (values[i] || []).map(head);
      if (must.every(function (m) { return h.indexOf(m) >= 0; })) {
        var col = function (name) {
          var k = h.indexOf(name); if (k < 0) h.forEach(function (x, j) { if (k < 0 && x.indexOf(name) === 0) k = j; }); return k;
        };
        return { rows: values.slice(i + 1), get: function (r, name) { var k = col(name); return k < 0 ? '' : str(r[k]); } };
      }
    }
    return null;
  }

  /** อ่านข้อมูลจากชีตแผนผลิต (แท็บ ตั้งค่าเครื่อง / กระบวนการผลิต / กำลังคน / เช็คชื่อรายวัน) */
  api.importFactory = function (token, src) {
    auth(token, { admin: true });
    if (!store.readExternal) fail('โหมดทดลองนำเข้าจาก Google Sheets ไม่ได้ — ใช้ปุ่ม "ใช้ข้อมูลเครื่องจักรมาตรฐาน" แทน');
    var m = str(src).match(/\/d\/([a-zA-Z0-9_-]{20,})/), id = m ? m[1] : str(src || settings().factorySheetId);
    if (!/^[a-zA-Z0-9_-]{20,}$/.test(id)) fail('ลิงก์ Google Sheets ไม่ถูกต้อง');
    var read = function (tab) { try { return store.readExternal(id, tab); } catch (e) { fail('เปิดชีตไม่ได้ (' + e.message + ') — บัญชีที่ติดตั้งระบบต้องมีสิทธิ์ดูชีตนี้'); } };
    var res = deptResolver(), names = {}, division = {}, headcount = {}, warn = [];
    // 1) เครื่องจักร
    var setT = sheetTable(read('ตั้งค่าเครื่อง'), ['ขั้นตอน / เครื่อง', 'แผนก']);
    var procT = sheetTable(read('กระบวนการผลิต'), ['รหัส', 'แผนก', 'ขั้นตอน / เครื่อง']);
    if (!setT && !procT) fail('ไม่พบแท็บ "ตั้งค่าเครื่อง" หรือ "กระบวนการผลิต" ในชีตนี้');
    var proc = {};
    if (procT) procT.rows.forEach(function (r) {
      var name = procT.get(r, 'ขั้นตอน / เครื่อง'); if (!name) return;
      proc[name] = { pcode: procT.get(r, 'รหัส'), dept: procT.get(r, 'แผนก'), unit: procT.get(r, 'หน่วยนับ'), method: procT.get(r, 'วิธีคำนวณ'),
        rate: procT.get(r, 'ค่ามาตรฐาน'), setupHrs: procT.get(r, 'เวลาตั้งเครื่อง'), minDays: procT.get(r, 'ระยะเวลาต่ำสุด'),
        minPeople: procT.get(r, 'คนขั้นต่ำ'), note: procT.get(r, 'หมายเหตุ') };
    });
    var list = [], seenM = {};
    function n(v) { return str(v) === '' ? '' : num(v); }
    function addM(name, deptName, extra) {
      if (!name || seenM[name]) return; seenM[name] = 1;
      var p = proc[name] || {}, code = res.find(deptName || p.dept, name);
      if (!code) return;
      list.push({ machine: name, dept: code, pcode: p.pcode || '', unit: p.unit || '', method: p.method || '', rate: n(p.rate), setupHrs: n(p.setupHrs),
        minDays: n(p.minDays), minPeople: n(p.minPeople), hrsPerDay: n(extra.hrs), pmHrs: n(extra.pm), substitutes: extra.sub || '', note: p.note || '' });
    }
    if (setT) setT.rows.forEach(function (r) {
      addM(setT.get(r, 'ขั้นตอน / เครื่อง'), setT.get(r, 'แผนก'), { hrs: setT.get(r, 'กำลัง ชม./วัน ปกติ'), pm: setT.get(r, 'ชม. PM'), sub: setT.get(r, 'เครื่องทดแทน') });
    });
    // ขั้นตอนที่มีในแท็บกระบวนการผลิตแต่ไม่อยู่ในตั้งค่าเครื่อง (เช่น งานย่อย "ทำมือ: ...") -> เพิ่มเข้าไปด้วย
    // ส่วนอัตราพิเศษ "(ไม่ใช่ขั้นตอนแยก)" เช่น เย็บกี่ (10 ยกขึ้นไป) -> ต่อท้ายหมายเหตุของเครื่องหลัก
    Object.keys(proc).forEach(function (k) {
      if (seenM[k]) return;
      var pr = proc[k];
      if (/ไม่ใช่ขั้นตอนแยก/.test(pr.note)) {
        var base = k.replace(/\s*\(.*\)\s*$/, '');
        var parent = list.filter(function (m) { return m.machine === base; })[0];
        if (parent) parent.note = J2(parent.note, k + ' ' + (pr.rate ? fmtRateTxt(pr) : ''));
        return;
      }
      addM(k, pr.dept, {});
    });
    // 2) กำลังคนตามแผน
    var hcT = sheetTable(read('กำลังคน'), ['แผนก', 'คนในแผนก']), lastDiv = '';
    if (hcT) hcT.rows.forEach(function (r) {
      var dn = hcT.get(r, 'แผนก'), dv = hcT.get(r, 'ฝ่าย') || lastDiv; lastDiv = dv;
      if (!dn || /รวม/.test(dn)) return;
      var code = res.find(dn); if (!code) return;
      names[code] = dn; headcount[code] = (headcount[code] || 0) + num(hcT.get(r, 'คนในแผนก')); if (dv) division[code] = dv;
    });
    // 3) รายชื่อพนักงาน
    var stT = sheetTable(read('เช็คชื่อรายวัน'), ['รหัส', 'ชื่อ - นามสกุล', 'แผนก']), staff = null;
    if (stT) {
      staff = [];
      stT.rows.forEach(function (r) {
        var nm = stT.get(r, 'ชื่อ - นามสกุล'), dn = stT.get(r, 'แผนก'); if (!nm || !dn) return;
        var code = res.find(dn); names[code] = names[code] || dn;
        var dv = stT.get(r, 'ฝ่าย'); if (dv && !division[code]) division[code] = dv;
        staff.push({ empId: stT.get(r, 'รหัส') || 'N:' + nm, name: nm, dept: code, group: stT.get(r, 'กลุ่มย่อย'), division: dv, shift: stT.get(r, 'กะ') });
      });
    } else warn.push('ไม่พบแท็บ "เช็คชื่อรายวัน" — ไม่ได้อัปเดตรายชื่อพนักงาน');
    var st = applyFactory({ machines: list, staff: staff, headcount: hcT ? headcount : null, division: division, names: names });
    var note = 'เครื่องจักร ' + list.length + ' รายการ' + (staff ? ' · พนักงาน ' + staff.length + ' คน (ใหม่ ' + st.added + ', ออก ' + st.left + ')' : '') +
      (res.created.length ? ' · สร้างแผนกใหม่: ' + res.created.join(', ') : '') + (warn.length ? ' · ' + warn.join(' · ') : '');
    setSetting('factorySheetId', id); setSetting('factoryImportedAt', nowIso()); setSetting('factoryImportNote', note);
    var out = factoryInfo(); out.message = note; return out;
  };

  /* ===================== นำเข้างาน + ขั้นตอนผลิตจากชีตแผนผลิต (แท็บ งานผลิต + วางขั้นตอนผลิต) ===================== */
  // ลำดับขั้นของเครื่อง/ขั้นตอนในแผนผลิต (เลขเดียวกัน = ทำพร้อมกันได้)
  var PLAN_STAGES = [
    [/^Proof|สั่งกระดาษ/i, 1], [/ตรวจเพลท|Block/i, 2], [/ออกเพลท|ตัดกระดาษเข้าเครื่อง/, 3], [/^พิมพ์|ออนดีมานด์|ondemand/i, 4],
    [/^เคลือบ/, 5], [/UV|ฟอยล์/i, 6], [/ตัดก่อนพับ|นับงานก่อนตัด/, 7], [/ตัดปลิว/, 8], [/พับ/, 9], [/ก่อนเข้าเล่ม|เก็บเล่ม/, 10],
    [/เย็บกี่|ไสกาว|เย็บมุงหลังคา/, 11], [/ตัด 3 ด้าน/, 12], [/ปกแข็ง|จั่วปัง|หุ้มฐาน|เจาะรู/, 13], [/ปั๊มนูน|ไดคัท manual|Auto ไดคัท/i, 14],
    [/แกะ/, 15], [/ปะกาว/, 16], [/^ทำมือ/, 17], [/^QC/i, 18], [/ชริ้งค์|แพ็ค/, 19]
  ];
  function planStage(name) { for (var i = 0; i < PLAN_STAGES.length; i++) if (PLAN_STAGES[i][0].test(name)) return PLAN_STAGES[i][1]; return 17; }
  /** 24/11/2026 หรือ 24/11/2569 -> 2026-11-24 */
  function dmyIso(v) {
    var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(str(v)); if (!m) return /^\d{4}-\d\d-\d\d/.test(str(v)) ? str(v).slice(0, 10) : '';
    var y = Number(m[3]); if (y > 2400) y -= 543;
    return y + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
  }
  var PLAN_JOB_STATUS = { 'อนุมัติแล้ว — รอเข้าผลิต': 'open', 'กำลังผลิต': 'open', 'ผลิตเสร็จ — รอส่ง': 'produced', 'พักงาน': 'hold',
    'ส่งครบแล้ว': 'completed', 'ปิดแล้ว': 'completed', 'ยกเลิก': 'cancelled' };
  function planJobState(s) { s = str(s); for (var k in PLAN_JOB_STATUS) if (s.indexOf(k) >= 0) return PLAN_JOB_STATUS[k]; return ''; }

  /**
   * แปลงตารางจากชีตแผนผลิตเป็นงาน + ขั้นตอน (ไม่เขียนลงฐานข้อมูล)
   * jobsVals = แท็บ "งานผลิต", planVals = แท็บ "วางขั้นตอนผลิต" (ค่าตามที่แสดงในชีต แถว 1 = ชื่อขั้นตอน, แถว 2 = หัวคอลัมน์)
   */
  /** ชม. ในชีต: "1:30" หรือ 1.5 */
  function hoursOf(v) { v = str(v); var m = v.match(/^(\d+):(\d\d)/); return m ? +m[1] + m[2] / 60 : num(v); }
  /**
   * แท็บ "ตารางเวลา" ของชีตแผนผลิต: แถวตรงกับ "วางขั้นตอนผลิต" · คอลัมน์ A = เลขที่งาน (ชิ้นส่วน)
   * แถว 1 มีหัวกลุ่ม "วันเริ่ม" / "วันเสร็จ" · แถว 2 = ชื่อขั้นตอน → { rows[i]: { no, steps: { ขั้น: [เริ่ม, เสร็จ] } } }
   * ขั้นที่ไม่มีวัน = ไม่ได้ใช้ หรือ ติ๊กเสร็จในชีตแล้ว
   */
  function planTimes(vals) {
    var out = { rows: [] }; if (!vals || vals.length < 3) return out;
    var h1 = vals[0].map(str), h2 = vals[1].map(str), s0 = h1.indexOf('วันเริ่ม'), e0 = h1.indexOf('วันเสร็จ');
    if (s0 < 0 || e0 <= s0) return out;
    for (var i = 2; i < vals.length; i++) {
      var r = vals[i], no = str(r[0]); if (!no) continue;
      var o = {}, any = false;
      for (var c = s0; c < e0; c++) {
        var a = dmyIso(r[c]), b = dmyIso(r[e0 + c - s0]);
        if (h2[c] && (a || b)) { o[h2[c]] = [a || b, b || a]; any = true; }
      }
      out.rows[i] = { no: no, steps: any ? o : {} };
    }
    return out;
  }
  function planToJobs(jobsVals, planVals, ttVals) {
    var jt = sheetTable(jobsVals, ['ชื่องาน', 'ลูกค้า', 'กำหนดส่ง', 'สถานะ']);
    if (!jt) fail('ไม่พบแท็บ "งานผลิต" (ต้องมีคอลัมน์ ชื่องาน / ลูกค้า / กำหนดส่ง / สถานะ)');
    var depts = byKey(departments(), 'code'), mach = byKey(store.read('Machines'), 'machine'), res = deptResolver();
    var jobs = {}, order = [];
    jt.rows.forEach(function (r) {
      var no = str(r[0]); if (!no || /^คำอธิบาย/.test(no)) return;
      var state = planJobState(jt.get(r, 'สถานะ')); if (!state) return;
      jobs[no] = { jobNo: no, jobName: jt.get(r, 'ชื่องาน'), customer: jt.get(r, 'ลูกค้า'), qty: num(jt.get(r, 'ยอดผลิต')), openDate: dmyIso(jt.get(r, 'วันออกใบสั่ง')),
        dueDate: dmyIso(jt.get(r, 'กำหนดส่ง')), state: state, quote: jt.get(r, 'หมายเลขใบเสนอราคา'), sales: jt.get(r, 'เซลล์'), urgent: !!jt.get(r, 'ด่วน'),
        ncr: jt.get(r, 'NCR'), parts: [] };
      order.push(no);
    });
    // แผนขั้นตอน: แถว 1 = ชื่อเครื่อง/ขั้นตอน (เซลล์แรกของกลุ่ม), แถว 2 = หัวคอลัมน์
    planVals = planVals || [];
    var hi = -1;
    for (var i = 0; i < Math.min(planVals.length, 10); i++) if ((planVals[i] || []).map(str).indexOf('เลขที่งาน') >= 0) { hi = i; break; }
    if (hi < 1) fail('ไม่พบแท็บ "วางขั้นตอนผลิต" หรือรูปแบบหัวตารางไม่ตรง');
    var h1 = planVals[hi - 1].map(str), h2 = planVals[hi].map(function (v) { return str(v).replace(/[▼]/g, '').trim(); });
    var W = h2.length, groups = [], first = h2.indexOf('ชนิดกระดาษ');
    for (var c = Math.max(first + 1, 1); c < W; c++) if (h1[c] && planStage(h1[c]) && h1[c] !== 'กระดาษ') groups.push({ name: h1[c], start: c });
    groups.forEach(function (g, k) { g.end = k + 1 < groups.length ? groups[k + 1].start : W; });
    function col(name) { return h2.indexOf(name); }
    var TT = planTimes(ttVals);
    var C = { no: col('เลขที่งาน'), part: col('ชิ้นส่วน'), paper: col('ชนิดกระดาษ'), gram: col('แกรม'), rel: col('ปล่อยเข้าแผน ✓'), cond: col('เงื่อนไข / ลำดับ / ดูสี') };
    planVals.slice(hi + 1).forEach(function (r, ri) {
      var no = str(r[C.no]); if (!no || !jobs[no]) return;
      var tt = TT.rows[hi + 1 + ri]; if (tt && tt.no.indexOf(no) !== 0) tt = null;
      var g = function (c) { return c >= 0 ? str(r[c]) : ''; };
      var part = { tt: tt ? tt.steps : null, name: g(C.part) || 'ชิ้นงาน', paper: [g(C.paper), g(C.gram) ? g(C.gram) + ' แกรม' : ''].filter(Boolean).join(' · '), released: g(C.rel) === '✓', cond: g(C.cond), uses: [] };
      groups.forEach(function (gr) {
        var f = {};
        for (var c = gr.start; c < gr.end; c++) if (h2[c] && f[h2[c]] === undefined) f[h2[c]] = str(r[c]);
        var tick = ['ใช้ ✓', 'ไดคัท ✓', 'ปั๊มนูน ✓'].some(function (k) { return f[k] === '✓'; });
        var target = num(f['ยอดเป้าหมาย']);
        var used = target > 0 || tick || (f['ยอดเป้าหมาย'] === undefined && num(f['วัน']) > 0);
        if (!used) return;
        var amt = Object.keys(f).filter(function (k) { return /^จำนวน/.test(k) && !/วัน|คน/.test(k); }).map(function (k) { return num(f[k]); }).filter(Boolean)[0];
        part.uses.push({ group: gr.name, target: target || amt || 0, date: f['วันที่ทำ'] || '', f: f });
      });
      jobs[no].parts.push(part);
    });
    // รวมเป็นขั้นตอน: 1 ขั้น ต่อ 1 เครื่อง/ขั้นตอน ต่อ 1 งาน (รายการย่อย = ชิ้นส่วน)
    return order.map(function (no) {
      var j = jobs[no], byGroup = {}, gorder = [];
      var names = {}; j.parts.forEach(function (p) { names[p.name] = (names[p.name] || 0) + 1; });
      var seen = {}; j.parts.forEach(function (p) { if (names[p.name] > 1) { seen[p.name] = (seen[p.name] || 0) + 1; p.label = p.name + ' (' + seen[p.name] + ')'; } else p.label = p.name; });
      j.parts.forEach(function (p) {
        p.uses.forEach(function (u) { if (!byGroup[u.group]) { byGroup[u.group] = []; gorder.push(u.group); } byGroup[u.group].push({ part: p, use: u }); });
      });
      var stages = gorder.map(planStage).filter(function (s, i, a) { return a.indexOf(s) === i; }).sort(function (a, b) { return a - b; });
      var steps = gorder.map(function (gname) {
        var m = mach[gname] || {}, code = str(m.dept) || res.find('', gname) || 'OTH';
        if (!depts[code]) code = 'OTH';
        var d = depts[code] || {}, list = byGroup[gname], kind = d.kind;
        var isPrint = code === 'PRN' || code === 'ODM', isPlate = code === 'PLT', dayType = list.every(function (x) { return x.use.f['ยอดเป้าหมาย'] === undefined; });
        var unit = code === 'PCK' && /แพ็ค/.test(gname) ? (list[0].use.f['หน่วย'] || 'ชิ้น') : isPrint ? 'แผ่น' : isPlate ? (/ตรวจ/.test(gname) ? 'กรอบ' : 'แผ่น') : dayType ? 'งาน' : str(m.unit) && !/ตามงานย่อย/.test(m.unit) ? str(m.unit) : d.unit || 'ชิ้น';
        var sigsTotal = 0, dates = [];
        var items = list.map(function (x) {
          var f = x.use.f, sigs = Math.max(1, num(f['ยกรวม']) || num(f['จำนวนยก'])), info = [];
          var target = x.use.target || (dayType ? 1 : code === 'PCK' || code === 'QC' ? j.qty : 0);
          var it = { name: x.part.label, target: target, unit: unit, part: x.part.label, plan: dmyIso(f['วันที่ทำ']), hrs: hoursOf(f['ชม.']) };
          var pi = x.part.uses.indexOf(x.use), pu = pi > 0 ? x.part.uses[pi - 1] : null, tp = x.part.tt;
          if (tp && tp[gname]) { it.ps = tp[gname][0]; it.pe = tp[gname][1]; }
          if (pu) { it.prev = pu.group; if (tp && tp[pu.group]) it.prevEnd = tp[pu.group][1]; }
          if (code === 'PCK' && f['หน่วย']) it.unit = f['หน่วย'];
          if (isPrint || kind === 'fold') {
            sigsTotal += sigs;
            if (sigs > 1) it.name = 'ยก 1-' + sigs + ' · ' + x.part.label;
            if (f['สีพิมพ์']) { it.fb = f['สีพิมพ์']; info.push('สี ' + f['สีพิมพ์']); }
            if (f['หน้าพิมพ์']) { it.style = f['หน้าพิมพ์']; info.push(f['หน้าพิมพ์']); }
            if (f['ประเภทพับ']) info.push(f['ประเภทพับ']);
            if (num(f['กรอบ'])) info.push('กรอบ ' + num(f['กรอบ']));
            if (num(f['ชิ้นเพลท'])) { it.plates = num(f['ชิ้นเพลท']); info.push('เพลท ' + num(f['ชิ้นเพลท']) + ' ชิ้น'); }
          }
          if (code === 'PUR' || code === 'CUT' && /เข้าเครื่อง/.test(gname)) { if (x.part.paper) info.push(x.part.paper); }
          if (code === 'PUR') {
            var cutUse = x.part.uses.filter(function (u) { return /ตัดกระดาษเข้าเครื่อง/.test(u.group); })[0];
            it.target = cutUse ? num(cutUse.f['จำนวนรีม']) || cutUse.target : 0; it.unit = 'รีม';
          }
          if (code === 'HND' && /^ทำมือ$/.test(gname)) {
            var subs = Object.keys(f).filter(function (k) { return / ✓$/.test(k) && f[k] === '✓'; }).map(function (k) { return k.replace(/ ✓$/, ''); });
            if (subs.length) info.push(subs.join(', '));
          }
          if (x.use.date) { info.push('แผน ' + x.use.date); dates.push(dmyIso(x.use.date)); }
          it.info = info.join(' · ');
          return it;
        });
        var purPaper = code === 'PUR' ? list.map(function (x) { return x.part.paper; }).filter(Boolean) : [];
        dates.sort();
        return {
          seq: stages.indexOf(planStage(gname)) + 1, dept: code, subtype: gname,
          detail: 'จากแผนผลิต' + (list.length > 1 ? ' · ' + list.length + ' ชิ้นส่วน' : '') + (dates[0] ? ' · เริ่มตามแผน ' + dates[0] : ''),
          unit: code === 'PUR' ? 'รีม' : unit, items: items, targetQty: items.reduce(function (a, it) { return a + num(it.target); }, 0),
          targetSigs: isPrint || kind === 'fold' ? sigsTotal : 0, paperType: purPaper.join(' / '), reams: code === 'PUR' ? items.reduce(function (a, it) { return a + num(it.target); }, 0) : 0
        };
      }).sort(function (a, b) { return a.seq - b.seq; });
      if (steps.length || j.state === 'produced') steps = steps.length ? withDeliveryStep(steps, depts) : [{ seq: 1, dept: 'DLV', unit: (depts.DLV || {}).unit || 'งาน', detail: 'ส่งงานให้ลูกค้า' }];
      steps.forEach(function (s) { if (s.dept === 'DLV') { s.targetQty = j.qty; s.items = [{ name: 'ส่งลูกค้า', target: j.qty, unit: 'ชิ้น', info: j.dueDate ? 'กำหนดส่ง ' + j.dueDate : '' }]; } });
      var papers = j.parts.filter(function (p) { return p.paper; }).map(function (p) { return (j.parts.length > 1 ? p.label + ': ' : '') + p.paper; });
      var fbs = [];
      steps.forEach(function (s) { (s.items || []).forEach(function (it) { if (it.fb && fbs.indexOf(it.fb) < 0) fbs.push(it.fb); }); });
      var conds = j.parts.map(function (p) { return p.cond; }).filter(Boolean);
      return {
        job: { jobNo: j.jobNo, jobName: j.jobName, customer: j.customer, openDate: j.openDate, dueDate: j.dueDate, qty: j.qty, unit: 'ชิ้น',
          paper: papers.filter(function (p, i, a) { return a.indexOf(p) === i; }).join(' / '), colors: fbs.join(', '), priority: j.urgent ? 1 : 0,
          note: ['นำเข้าจากชีตแผนผลิต', j.quote ? 'ใบเสนอราคา ' + j.quote : '', j.sales ? 'เซลล์: ' + j.sales : '', j.ncr ? 'NCR: ' + j.ncr : ''].concat(conds).filter(Boolean).join('\n') },
        state: j.state, released: j.parts.some(function (p) { return p.released; }), steps: steps
      };
    });
  }

  /**
   * นำเข้า/อัปเดตงานจากชีตแผนผลิต
   *  - งานใหม่: สร้างงาน + ขั้นตอน (ผลิตเสร็จ-รอส่ง = ขั้นผลิตเสร็จหมด เหลือจัดส่ง, พักงาน = พักงาน)
   *  - งานที่เคยนำเข้า: อัปเดตข้อมูลงาน/สถานะ และขั้นตอน (ถ้ายังไม่เริ่มผลิต)
   *  - งานที่สร้างเองในระบบ (เช่น จาก PDF) เลขที่ซ้ำ: ไม่แตะ
   */
  function applyPlanJobs(list) {
    var now = nowIso(), jobs = store.read('Jobs'), steps = store.read('Steps');
    var byNo = {}; jobs.forEach(function (j) { byNo[str(j.jobNo)] = j; });
    var stepsOf = {}; steps.forEach(function (s) { (stepsOf[s.jobId] = stepsOf[s.jobId] || []).push(s); });
    var st = { added: 0, updated: 0, skipped: 0, closed: 0, steps: 0 }, drop = {}, newSteps = [];
    list.forEach(function (x) {
      var cur = byNo[x.job.jobNo], mine = cur && str(cur.createdBy) === 'import:plan';
      if (cur && !mine) { st.skipped++; return; }
      if (!cur && (x.state === 'completed' || x.state === 'cancelled')) return;
      var status = x.state === 'completed' ? 'completed' : x.state === 'cancelled' ? 'cancelled' : x.state === 'hold' ? 'hold' :
        x.steps.length && (x.released || x.state === 'produced') ? 'active' : 'planning';
      var row = Object.assign({}, x.job, { status: status, updatedAt: now });
      if (cur) {
        if (cur.status === status && ['completed', 'cancelled'].indexOf(status) >= 0) return;
        Object.assign(cur, row); st[status === 'completed' || status === 'cancelled' ? 'closed' : 'updated']++;
        var old = stepsOf[cur.jobId] || [];
        var started = old.some(function (s) { return s.status !== 'pending' && s.status !== 'done' || num(s.goodQty) || num(s.wasteQty); });
        if (started && x.steps.length) refreshPlanDates(old, x.steps);
        if (started || status === 'completed' || status === 'cancelled' || !x.steps.length) return;
        old.forEach(function (s) { drop[s.stepId] = 1; });
        addSteps(cur.jobId, x);
      } else {
        var id = store.uuid();
        jobs.push(Object.assign(row, { jobId: id, size: '', pages: '', pdfUrl: '', rawText: '', createdBy: 'import:plan', createdAt: now,
          plannedBy: status === 'active' ? 'import:plan' : '', plannedAt: status === 'active' ? now : '' }));
        st.added++;
        addSteps(id, x);
      }
    });
    /** งานที่เริ่มผลิตแล้ว (ไม่แทนขั้นตอน): อัปเดตเฉพาะวันที่/ชม.ตามแผนของรายการเดิม */
    function refreshPlanDates(old, fresh) {
      old.forEach(function (s) {
        var nx = fresh.filter(function (f) { return f.dept === str(s.dept) && str(f.subtype) === str(s.subtype); })[0]; if (!nx) return;
        var items = normItems(s.items), map = {}; (nx.items || []).forEach(function (it) { map[str(it.name)] = it; });
        var changed = false;
        items.forEach(function (it) {
          var n = map[it.name]; if (!n) return;
          PLAN_ITEM_KEYS.forEach(function (k) { var v = n[k] === undefined ? '' : n[k]; if ((it[k] === undefined ? '' : it[k]) !== v) { if (v === '') delete it[k]; else it[k] = v; changed = true; } });
        });
        if (changed) s.items = JSON.stringify(normItems(items));
      });
    }
    function addSteps(jobId, x) {
      x.steps.forEach(function (s) {
        var done = x.state === 'produced' && s.dept !== 'DLV';
        var items = normItems(s.items).map(function (it) { it.done = done; return it; });
        newSteps.push({ stepId: store.uuid(), jobId: jobId, seq: s.seq, dept: s.dept, subtype: s.subtype || '', detail: s.detail || '', unit: s.unit || '',
          targetQty: num(s.targetQty), targetSigs: num(s.targetSigs), wasteAllow: 0, paperType: s.paperType || '', paperBrand: '', paperSize: '', reams: num(s.reams),
          status: done ? 'done' : 'pending', goodQty: 0, wasteQty: 0, doneSigs: done ? num(s.targetSigs) : 0, assignee: done ? 'import:plan' : '',
          startedAt: '', finishedAt: done ? now : '', updatedAt: now, items: items.length ? JSON.stringify(items) : '' });
        st.steps++;
      });
    }
    store.replaceAll('Jobs', jobs);
    store.replaceAll('Steps', steps.filter(function (s) { return !drop[s.stepId]; }).concat(newSteps));
    return st;
  }

  api.importPlanJobs = function (token, src) {
    auth(token, { admin: true });
    if (!store.readExternal) fail('โหมดทดลองนำเข้าจาก Google Sheets ไม่ได้');
    var m = str(src).match(/\/d\/([a-zA-Z0-9_-]{20,})/), id = m ? m[1] : str(src || settings().factorySheetId);
    if (!/^[a-zA-Z0-9_-]{20,}$/.test(id)) fail('ลิงก์ Google Sheets ไม่ถูกต้อง');
    var read = function (tab, cols) { try { return store.readExternal(id, tab, cols); } catch (e) { fail('เปิดชีตไม่ได้ (' + e.message + ') — บัญชีที่ติดตั้งระบบต้องมีสิทธิ์ดูชีตนี้'); } };
    var jv = read('งานผลิต', 20), pv = read('วางขั้นตอนผลิต', 600);
    if (!jv) fail('ไม่พบแท็บ "งานผลิต" ในชีตนี้');
    if (!pv) fail('ไม่พบแท็บ "วางขั้นตอนผลิต" ในชีตนี้');
    var tv = null; try { tv = store.readExternal(id, 'ตารางเวลา', 400); } catch (e) { tv = null; }
    var st = applyPlanJobs(planToJobs(jv, pv, tv));
    var note = 'งานใหม่ ' + st.added + ' งาน · อัปเดต ' + st.updated + ' · ปิดงาน ' + st.closed + ' · ขั้นตอน ' + st.steps + ' ขั้น' +
      (st.skipped ? ' · ข้าม ' + st.skipped + ' งาน (มีในระบบแล้วจากใบสั่ง PDF)' : '');
    setSetting('factorySheetId', id); setSetting('planImportedAt', nowIso()); setSetting('planImportNote', note);
    return { message: note, stats: st };
  };

  api.saveStaff = function (token, p) {
    var me = auth(token);
    if (me.role !== 'admin') {
      // พนักงานแผนก: เพิ่ม/แก้ไขได้เฉพาะคนในแผนกตัวเอง
      p = Object.assign({}, p, { dept: me.dept });
      var origRow = store.read('Staff').filter(function (r) { return str(r.empId) === str(p.origId || p.empId); })[0];
      if (str(p.origId) && origRow && str(origRow.dept) !== me.dept) fail('แก้ไขได้เฉพาะพนักงานในแผนกตัวเอง');
      if (!str(p.origId) && origRow) fail('รหัสพนักงานนี้มีอยู่แล้ว (' + str(origRow.name) + ')');
    }
    var o = { empId: str(p.empId).replace(/[<>"'`\\]/g, '').slice(0, 40), name: str(p.name).slice(0, 120), dept: str(p.dept), group: str(p.group), division: str(p.division), shift: str(p.shift),
      active: p.active === false ? 'FALSE' : 'TRUE', updatedAt: nowIso() };
    if (!o.name) fail('กรุณากรอกชื่อพนักงาน');
    if (!o.empId) o.empId = 'N:' + o.name;
    var d = byKey(departments(), 'code')[o.dept]; if (!d) fail('ไม่พบแผนก ' + o.dept);
    if (!o.division) o.division = d.division;
    var orig = str(p.origId) || o.empId;
    if (orig !== o.empId && store.read('Staff').some(function (r) { return str(r.empId) === o.empId; })) fail('รหัสพนักงานซ้ำ: ' + o.empId);
    if (store.read('Staff').some(function (r) { return str(r.empId) === orig; })) store.update('Staff', 'empId', orig, o);
    else store.insert('Staff', o);
    return me.role === 'admin' ? staffList() : staffList().filter(function (x) { return x.dept === me.dept; });
  };
  /** ข้อมูลแผนก: เครื่องจักร + รายชื่อพนักงาน (พนักงานดูได้เฉพาะแผนกตัวเอง) */
  api.deptInfo = function (token, code) {
    var me = auth(token);
    code = me.role === 'admin' ? str(code) || me.dept : me.dept;
    var d = byKey(departments(), 'code')[code]; if (!d) fail('ไม่พบแผนก');
    return { dept: d, machines: machines().filter(function (m) { return m.dept === code; }), staff: staffList().filter(function (x) { return x.dept === code; }) };
  };
  /** ลงทะเบียน/แก้ไขแผนกทีละแผนก (admin) */
  api.saveDepartment = function (token, d, isNew) {
    auth(token, { admin: true });
    var code = str(d.code).toUpperCase();
    if (!/^[A-Z0-9_]{2,10}$/.test(code)) fail('รหัสแผนกต้องเป็น A-Z/0-9 2-10 ตัว');
    if (!str(d.name)) fail('กรุณาตั้งชื่อแผนก');
    var exists = store.read('Departments').some(function (r) { return str(r.code) === code; });
    if (isNew && exists) fail('รหัสแผนก ' + code + ' มีอยู่แล้ว');
    var row = {
      code: code, name: str(d.name), order: num(d.order) || 50, kind: ['plan', 'purchase', 'print', 'fold', 'general', 'support'].indexOf(str(d.kind)) >= 0 ? str(d.kind) : 'general',
      subtypes: splitList(d.subtypes).join(','), unit: str(d.unit), sigLabel: str(d.sigLabel), keywords: str(d.keywords), color: str(d.color) || '#64748b',
      active: d.active === false || d.active === 'FALSE' ? 'FALSE' : 'TRUE', division: str(d.division), headcount: num(d.headcount) || '',
        phase: PHASE_KEYS.indexOf(str(d.phase)) >= 0 ? str(d.phase) : ''
    };
    if (d.langs !== undefined) row.langs = normLangs(d.langs);
    if (d.waitPaper !== undefined) row.waitPaper = d.waitPaper === true || /^(true|1)$/i.test(str(d.waitPaper)) ? 'TRUE' : 'FALSE';
    if (exists) store.update('Departments', 'code', code, row); else store.insert('Departments', row);
    return departments();
  };
  api.deleteStaff = function (token, empId) {
    auth(token, { admin: true });
    store.remove('Staff', 'empId', str(empId));
    return staffList();
  };

  api.saveSettings = function (token, obj) {
    auth(token, { admin: true });
    var existing = byKey(store.read('Settings'), 'key');
    Object.keys(obj).forEach(function (k) {
      if (!(k in DEFAULT_PARSER)) return;
      if (existing[k]) store.update('Settings', 'key', k, { value: str(obj[k]) });
      else store.insert('Settings', { key: k, value: str(obj[k]) });
    });
    return settings();
  };

  /** ลิงก์ระบบเพลท (เมนู "บันทึก / อัปเดตเพลท" ของแผนกเพลท) — ใช้เมื่อระบบเพลทอยู่คนละที่ เช่น http://PC-PLATE:8080/ */
  api.setPlateUrl = function (token, url) {
    auth(token, { admin: true });
    url = str(url);
    if (url && !/^https?:\/\/[^\s"'<>]+$/i.test(url)) fail('ลิงก์ต้องขึ้นต้นด้วย http:// หรือ https://');
    if (byKey(store.read('Settings'), 'key').plateUrl) store.update('Settings', 'key', 'plateUrl', { value: url });
    else store.insert('Settings', { key: 'plateUrl', value: url });
    return settings();
  };

  // ----- งาน (Jobs) -----
  /** ภาพรวมทุกงาน — เฉพาะ PPC/admin (พนักงานแผนกเห็นเฉพาะงานของแผนกตัวเองผ่าน deptQueue) */
  api.listJobs = function (token, filter) {
    auth(token, { admin: true });
    filter = filter || {};
    var steps = stepsByJob();
    var jobs = store.read('Jobs').map(function (j) {
      var o = normJob(j);
      o.steps = (steps[o.jobId] || []).map(function (s) {
        var r = stepRange(s);
        return { stepId: s.stepId, seq: s.seq, dept: s.dept, subtype: s.subtype, stage: s.stage, goodQty: s.goodQty, targetQty: s.targetQty,
          ps: r.a, pe: r.b, ph: r.h, startedAt: s.startedAt, finishedAt: s.finishedAt, colorAppt: s.colorAppt, colorNote: s.colorNote, unit: s.unit };
      });
      return o;
    });
    // คลังงานเก่า (archive): ไม่แสดงในรายการปกติ — ค้นได้ด้วย status 'archived'
    if (filter.status === 'archived') jobs = jobs.filter(function (j) { return j.archived; });
    else if (!filter.withArchived) jobs = jobs.filter(function (j) { return !j.archived; });
    if (filter.status && filter.status !== 'all' && filter.status !== 'archived') {
      jobs = jobs.filter(function (j) { return filter.status === 'open' ? (j.status !== 'completed' && j.status !== 'cancelled') : j.status === filter.status; });
    }
    jobs.sort(function (a, b) { return (a.dueDate || '9999').localeCompare(b.dueDate || '9999'); });
    return jobs;
  };

  api.getJob = function (token, jobId) {
    var user = auth(token);
    var j = store.read('Jobs').filter(function (x) { return x.jobId === jobId; })[0];
    if (!j) fail('ไม่พบงานนี้');
    var limited = user.role !== 'admin';
    var job = normJob(j, !limited);
    job.steps = stepsByJob()[jobId] || [];
    if (limited && job.status === 'planning') fail('งานนี้ยังไม่ลงแผนผลิต');
    if (limited) {
      // พนักงานแผนก: เห็นเฉพาะขั้นตอนและประวัติของแผนกตัวเอง
      job.steps = job.steps.filter(function (s) { return s.dept === user.dept; });
      if (!job.steps.length) fail('งานนี้ไม่มีขั้นตอนของแผนกคุณ');
      delete job.pdfUrl;
      job.limited = true;
    }
    job.logs = store.read('Logs').filter(function (l) { return l.jobId === jobId && (!limited || l.dept === user.dept); }).map(function (l) {
      return { logId: l.logId, stepId: l.stepId, dept: l.dept, username: l.username, at: str(l.at), action: l.action,
        good: num(l.good), waste: num(l.waste), sigs: num(l.sigs), note: str(l.note), item: str(l.item) };
    }).sort(function (a, b) { return b.at.localeCompare(a.at); });
    return job;
  };

  /** สร้าง/แก้ไขงาน พร้อมรายการขั้นตอน (ขั้นตอนที่มี stepId เดิมจะเก็บยอดผลิตไว้) */
  api.saveJob = function (token, job, steps, opts) {
    opts = opts || {};
    var user = auth(token, { admin: true });
    if (!str(job.jobNo) && !str(job.jobName)) fail('กรุณากรอกเลขที่งาน หรือ ชื่องาน');
    var deptList = departments();
    var deptCodes = deptList.map(function (d) { return d.code; });
    var deptByCode = byKey(deptList, 'code');
    function d0(code) { return deptByCode[code] || {}; }
    steps = (steps || []).filter(function (s) { return str(s.dept); });
    steps.forEach(function (s) { if (deptCodes.indexOf(str(s.dept)) < 0) fail('ไม่พบแผนก ' + s.dept); });
    // งานใหม่ทุกงานจบที่แผนกจัดส่ง (ถ้ายังไม่มีในขั้นตอน) — แก้ไข/ลบออกได้ภายหลัง
    if (!str(job.jobId) && !opts.noDelivery) steps = withDeliveryStep(steps, deptByCode);

    var jobs = store.read('Jobs');
    var dupe = str(job.jobNo) && jobs.filter(function (x) { return str(x.jobNo) === str(job.jobNo) && x.jobId !== job.jobId; })[0];
    if (dupe) fail('เลขที่งาน ' + job.jobNo + ' มีอยู่แล้วในระบบ');

    var jobId = str(job.jobId);
    var data = {};
    ['jobNo', 'jobName', 'customer', 'openDate', 'dueDate', 'unit', 'size', 'pages', 'paper', 'colors', 'note', 'priority']
      .forEach(function (c) { data[c] = str(job[c]); });
    if (job.storeLoc !== undefined) data.storeLoc = str(job.storeLoc).slice(0, 300);
    data.qty = num(job.qty);
    if (job.pdfUrl !== undefined) data.pdfUrl = str(job.pdfUrl);
    if (job.rawText !== undefined) data.rawText = str(job.rawText).slice(0, 45000);
    if (job.pdfBase64) {
      try { data.pdfUrl = store.saveFile((data.jobNo || 'job') + '.pdf', 'application/pdf', job.pdfBase64) || data.pdfUrl || ''; }
      catch (e) { data.pdfUrl = data.pdfUrl || ''; }
    }
    data.updatedAt = nowIso();
    // opts.draft = อัปโหลดเข้าระบบก่อน (สถานะ "รอลงแผน" แผนกยังไม่เห็น) · opts.release = ลงแผนส่งเข้าแผนก
    if (opts.release && !steps.length) fail('ต้องมีขั้นตอนการผลิตอย่างน้อย 1 ขั้นตอนก่อนลงแผน');
    var cur = jobId && jobs.filter(function (x) { return x.jobId === jobId; })[0];
    if (cur) {
      if (cur.status === 'planning' && opts.release) { data.status = 'active'; data.plannedBy = user.username; data.plannedAt = nowIso(); }
      store.update('Jobs', 'jobId', jobId, data);
    } else {
      jobId = store.uuid();
      data.jobId = jobId; data.createdBy = user.username; data.createdAt = nowIso();
      if (opts.draft && !opts.release) data.status = 'planning';
      else { data.status = 'active'; data.plannedBy = user.username; data.plannedAt = nowIso(); }
      store.insert('Jobs', data);
    }

    var existing = byKey(store.read('Steps').filter(function (s) { return s.jobId === jobId; }), 'stepId');
    var keep = {};
    steps.forEach(function (s, i) {
      var row = {
        jobId: jobId, seq: num(s.seq) || i + 1, dept: str(s.dept), subtype: str(s.subtype), detail: str(s.detail),
        unit: str(s.unit) || d0(s.dept).unit || '', targetQty: num(s.targetQty), targetSigs: num(s.targetSigs), wasteAllow: num(s.wasteAllow),
        paperType: str(s.paperType), paperBrand: str(s.paperBrand), paperSize: str(s.paperSize), reams: num(s.reams),
        updatedAt: nowIso()
      };
      var pd = planDates(s); row.planStart = pd.planStart; row.planEnd = pd.planEnd; row.planHrs = pd.planHrs;
      row.planAuto = str(s.planAuto) === '1' && pd.planStart ? '1' : '';
      row.colorAppt = ymdhm(s.colorAppt); row.colorNote = str(s.colorNote).slice(0, 200);
      var items = normItems(s.items);
      if (s.stepId && existing[s.stepId]) {
        // เก็บยอดที่บันทึกไว้แล้วของรายการย่อยเดิม (จับคู่ด้วยชื่อ)
        // ชื่อซ้ำกันได้ (เช่น 2 ยกชื่อเดียวกัน) -> จับคู่ตามลำดับที่พบ
        var old = {};
        normItems(existing[s.stepId].items).forEach(function (o) { (old[o.name] = old[o.name] || []).push(o); });
        items.forEach(function (it) { var o = old[it.name] && old[it.name].shift(); if (o) { it.good = o.good; it.waste = o.waste; it.done = o.done; } else { it.good = 0; it.waste = 0; it.done = false; } });
      } else {
        items.forEach(function (it) { it.good = 0; it.waste = 0; it.done = false; });
      }
      row.items = items.length ? JSON.stringify(items) : '';
      if (items.length) {
        var anyTarget = items.some(function (it) { return it.target; });
        if (anyTarget && !row.targetQty) row.targetQty = items.reduce(function (a, it) { return a + it.target; }, 0);
        if (d0(row.dept).kind === 'print' || d0(row.dept).kind === 'fold') row.targetSigs = items.reduce(function (a, it) { return a + sigCount(it.name); }, 0);
      }
      if (s.stepId && existing[s.stepId]) {
        keep[s.stepId] = true;
        if (items.length) {
          row.goodQty = items.reduce(function (a, it) { return a + it.good; }, 0);
          row.wasteQty = items.reduce(function (a, it) { return a + it.waste; }, 0);
          row.doneSigs = items.filter(function (it) { return it.done; }).reduce(function (a, it) { return a + sigCount(it.name); }, 0);
        }
        store.update('Steps', 'stepId', s.stepId, row);
      } else {
        row.stepId = store.uuid(); row.status = 'pending'; row.goodQty = 0; row.wasteQty = 0; row.doneSigs = 0;
        store.insert('Steps', row);
      }
    });
    Object.keys(existing).forEach(function (id) { if (!keep[id]) store.remove('Steps', 'stepId', id); });
    refreshJobStatus(jobId);
    return api.getJob(token, jobId);
  };

  /** เพิ่มขั้น "จัดส่ง" ต่อท้ายให้งานที่ยังเปิดอยู่และยังไม่มีขั้นจัดส่ง -> จำนวนงานที่เพิ่ม */
  api.addDeliverySteps = function (token) {
    auth(token, { admin: true });
    var dl = byKey(departments(), 'code').DLV;
    if (!dl || !dl.active) fail('ไม่พบแผนกจัดส่ง (DLV) หรือปิดใช้งานอยู่');
    var steps = stepsByJob(), n = 0;
    jobsWithoutDelivery().forEach(function (j) {
      var max = (steps[j.jobId] || []).reduce(function (a, s) { return Math.max(a, num(s.seq)); }, 0);
      store.insert('Steps', { stepId: store.uuid(), jobId: j.jobId, seq: max + 1, dept: 'DLV', subtype: '', detail: 'ส่งงานให้ลูกค้า', unit: dl.unit || 'งาน',
        targetQty: 0, targetSigs: 0, wasteAllow: 0, paperType: '', paperBrand: '', paperSize: '', reams: 0, items: '', status: 'pending', goodQty: 0, wasteQty: 0, doneSigs: 0, updatedAt: nowIso() });
      n++;
    });
    return n;
  };

  api.setJobStatus = function (token, jobId, status) {
    auth(token, { admin: true });
    if (['active', 'hold', 'cancelled', 'planning'].indexOf(status) < 0) fail('สถานะไม่ถูกต้อง');
    if (status === 'planning') {
      var started = (stepsByJob()[jobId] || []).some(function (s) { return s.stage === 'in_progress' || s.stage === 'done' || s.goodQty || s.wasteQty; });
      if (started) fail('งานนี้เริ่มผลิตแล้ว ดึงกลับไปรอลงแผนไม่ได้ (ใช้ "พักงาน" แทน)');
    }
    store.update('Jobs', 'jobId', jobId, { status: status, updatedAt: nowIso() });
    if (status === 'active') refreshJobStatus(jobId);
    return true;
  };

  /** ลงแผนผลิต: ส่งงานที่ "รอลงแผน" เข้าแผนก (ใส่ได้หลายงานพร้อมกัน) */
  api.releaseJobs = function (token, jobIds) {
    var user = auth(token, { admin: true });
    var steps = stepsByJob(), done = [], errors = [];
    (jobIds || []).forEach(function (id) {
      var j = store.read('Jobs').filter(function (x) { return x.jobId === id; })[0];
      if (!j) return;
      var name = j.jobNo || j.jobName;
      if (j.status !== 'planning') { errors.push(name + ': ลงแผนไปแล้ว'); return; }
      if (!(steps[id] || []).length) { errors.push(name + ': ยังไม่มีขั้นตอนการผลิต'); return; }
      store.update('Jobs', 'jobId', id, { status: 'active', plannedBy: user.username, plannedAt: nowIso(), updatedAt: nowIso() });
      refreshJobStatus(id);
      done.push(name);
    });
    return { released: done, errors: errors };
  };

  api.deleteJob = function (token, jobId) {
    auth(token, { admin: true });
    store.remove('Steps', 'jobId', jobId);
    store.remove('Logs', 'jobId', jobId);
    store.remove('Jobs', 'jobId', jobId);
    return true;
  };

  // ----- คิวงานของแผนก -----
  api.deptQueue = function (token, dept) {
    var user = auth(token);
    dept = dept || user.dept;
    if (!canWorkDept(user, dept)) fail('คุณดูได้เฉพาะงานของแผนกตัวเอง');
    var jobs = byKey(store.read('Jobs').map(function (j) { return normJob(j); }), 'jobId');
    var steps = stepsByJob();
    var out = [];
    var cutoff = Date.now() - 30 * 864e5;
    Object.keys(steps).forEach(function (jobId) {
      var job = jobs[jobId];
      if (!job || job.status === 'cancelled' || job.status === 'planning') return;
      var all = steps[jobId];
      all.forEach(function (s) {
        if (s.dept !== dept) return;
        if (s.stage === 'skipped' || s.dupWait) return;
        if (s.stage === 'done' && s.finishedAt && new Date(s.finishedAt).getTime() < cutoff) return;
        var prev = all.filter(function (o) { return o.seq < s.seq; });
        var next = all.filter(function (o) { return o.seq > s.seq; });
        out.push({
          step: s, job: job, onHold: job.status === 'hold',
          route: user.role === 'admin' ? all.map(function (o) { return { dept: o.dept, seq: o.seq, stage: o.stage, me: o.stepId === s.stepId }; }) : [],
          prevDone: prev.filter(function (o) { return o.stage === 'done'; }).map(function (o) { return o.dept; }),
          nextDepts: next.length ? next.filter(function (o) { return o.seq === next[0].seq; }).map(function (o) { return o.dept; }) : []
        });
      });
    });
    out.sort(function (a, b) {
      var p = (num(b.job.priority) - num(a.job.priority));
      if (p) return p;
      return (a.job.dueDate || '9999').localeCompare(b.job.dueDate || '9999');
    });
    return out;
  };

  /**
   * ตรวจแผนรายแผนก (ฟอร์มพิมพ์): 1 แถว = 1 ชิ้นส่วน ของขั้นตอนที่ยังไม่เสร็จ (งานที่ลงแผนแล้ว)
   *  - วันเริ่ม/วันจบ จากตารางเวลาของชีตแผนผลิต (ps/pe) · งานที่สร้างในระบบเองยังไม่มีวัน → กลุ่ม "ยังไม่มีวันในแผน"
   *  - ชิ้นส่วนที่นำเข้าจากแผนแต่ไม่มีวันในตารางเวลา = เสร็จ/ไม่ได้ใช้ในชีต → ไม่แสดง (เหมือนหน้าเดิมในชีต)
   *  dept = '' (admin) → ทุกแผนก (พิมพ์ทุกแผนก)
   */
  api.planCheck = function (token, dept) {
    var user = auth(token);
    dept = user.role === 'admin' ? str(dept) : user.dept;
    var jobs = byKey(store.read('Jobs').map(function (j) { return normJob(j); }), 'jobId'), steps = stepsByJob(), rows = [], dm = byKey(departments(), 'code');
    var deptLabel = function (c) { return dm[c] ? dm[c].name : c; };
    Object.keys(steps).forEach(function (jobId) {
      var j = jobs[jobId]; if (!j || j.status !== 'active') return;
      var all = steps[jobId].slice().sort(function (a, b) { return a.seq - b.seq; });
      all.forEach(function (s) {
        if ((dept && s.dept !== dept) || s.dept === 'DLV' || s.stage === 'done' || s.stage === 'skipped') return;
        var items = s.items.length ? s.items : [{ name: s.subtype || deptLabel(s.dept), target: s.targetQty, unit: s.unit, good: s.goodQty }];
        var before = all.filter(function (o) { return o.seq < s.seq; }), last = before.length ? before[before.length - 1] : null;
        // วันผลิตที่ PPC ใส่ในขั้นตอน = ใช้กับรายการที่ยังไม่มีวันจากแผนผลิต · ชม.งานของขั้นตอนแบ่งให้รายการที่ไม่มี ชม. ตามยอด
        var sA = s.planStart || s.planEnd, sB = s.planEnd || s.planStart;
        var noH = items.filter(function (it) { return !it.done && !num(it.hrs); }), noHT = noH.reduce(function (a, it) { return a + num(it.target); }, 0);
        items.forEach(function (it) {
          if (it.done) return;
          var imported = it.part !== undefined || it.plan !== undefined || it.hrs !== undefined;
          var ips = it.ps || it.pe || sA || '', ipe = it.pe || it.ps || sB || '';
          if (imported && !ips) return;
          var hrs = num(it.hrs) || (s.planHrs && noH.indexOf(it) >= 0 ? s.planHrs * (noHT ? num(it.target) / noHT : 1 / noH.length) : 0);
          var pv = '', pe = '', pd = true;
          if (it.prev) {
            pv = it.prev;
            var ps = all.filter(function (o) { return o.subtype === it.prev; })[0], pit = ps && ps.items.filter(function (x) { return x.part === it.part; })[0];
            pd = ps ? ps.stage === 'done' || !!(pit && pit.done) : !it.prevEnd;
            if (!pd) pe = it.prevEnd || '';
          } else if (last) {
            var lp = before.filter(function (o) { return o.seq === last.seq; });
            pv = lp.map(function (o) { return o.subtype || deptLabel(o.dept); }).join(', ');
            pd = lp.every(function (o) { return o.stage === 'done' || o.stage === 'skipped'; });
          }
          rows.push({ d: s.dept, m: s.subtype || '', j: j.jobNo || '-', n: j.jobName, nm: it.name, h: Math.round(hrs * 100) / 100, t: num(it.target), u: it.unit || s.unit,
            g: num(it.good), q: j.qty, qu: j.unit, si: ips, ei: ipe, due: j.dueDate, pv: pv, pd: pd ? 1 : 0, pe: pe,
            urg: num(j.priority) > 0 ? 1 : 0, fb: it.fb || '', st: it.style || '', run: s.stage === 'in_progress' ? 1 : 0, sid: s.stepId,
            c: j.customer || '', pt: it.part || '', ca: s.colorAppt || '', cn: s.colorNote || '' });
        });
      });
    });
    // งานซ่อม (Rework) ที่ยังไม่เสร็จ = งานด่วนของแผนกนั้น
    reworkRows(dept).forEach(function (r) { rows.push(r); });
    var cap = {}, md = {}; machines().forEach(function (m) { if (m.active !== false) { cap[m.machine] = num(m.hrsPerDay); md[m.machine] = m.dept; } });
    return { rows: rows, cap: cap, md: md, hol: holidayMap(), dt: downtimeMap(), depts: departments().filter(function (d) { return d.active && d.code !== 'DLV'; })
      .map(function (d) { return { code: d.code, name: d.name, color: d.color, langs: d.langs }; }) };
  };
  /** ภาษาของเอกสารพิมพ์ (ตรวจแผนรายแผนก) — admin ตั้งได้ทุกแผนก · พนักงานตั้งได้เฉพาะแผนกตัวเอง */
  api.setDeptLangs = function (token, code, langs) {
    var user = auth(token); code = str(code);
    if (!canWorkDept(user, code)) fail('ตั้งค่าได้เฉพาะแผนกตัวเอง');
    if (!byKey(departments(), 'code')[code]) fail('ไม่พบแผนก');
    store.update('Departments', 'code', code, { langs: normLangs(langs) });
    return departments();
  };

  /** opts: { assignee: 'ชื่อพนักงานที่ทำ (คั่นด้วย ,)', subtype: 'เครื่องที่ใช้' } */
  api.startStep = function (token, stepId, opts) {
    var user = auth(token);
    opts = opts || {};
    var s = getStepForUser(user, stepId);
    if (s.stage === 'in_progress') return true;
    if (s.stage === 'done') fail('ขั้นตอนนี้เสร็จแล้ว');
    if (s.stage === 'upcoming' && user.role !== 'admin') fail('ยังไม่พร้อมผลิต — รอ: ' + s.waitingFor.join(', '));
    var patch = { status: 'in_progress', assignee: str(opts.assignee).slice(0, 300) || user.username, startedAt: s.startedAt || nowIso(), updatedAt: nowIso() };
    var d = byKey(departments(), 'code')[s.dept];
    if (str(opts.subtype) && d && splitList(d.subtypes).indexOf(str(opts.subtype)) >= 0) patch.subtype = str(opts.subtype);
    store.update('Steps', 'stepId', stepId, patch);
    addLog(user, s, 'start', 0, 0, 0, '');
    return true;
  };

  /** บันทึกยอดผลิต (ยอดดี / ยอดเสีย / ยก) ได้หลายครั้ง ยอดจะสะสม */
  api.logProduction = function (token, stepId, data) {
    var user = auth(token);
    var s = getStepForUser(user, stepId);
    if (s.stage === 'upcoming' && user.role !== 'admin') fail('ยังไม่พร้อมผลิต — รอ: ' + s.waitingFor.join(', '));
    if (s.stage === 'done' && user.role !== 'admin') fail('ขั้นตอนนี้ปิดแล้ว');
    var good = num(data.good), waste = num(data.waste), sigs = num(data.sigs);
    // ยอดติดลบ (แก้ยอดที่บันทึกผิด) ทำได้เฉพาะ admin/PPC และยอดสะสมต้องไม่ต่ำกว่า 0
    var negs = [good, waste, sigs].concat((Array.isArray(data.items) ? data.items : []).reduce(function (a, r) { return a.concat([num(r.good), num(r.waste)]); }, []));
    if (negs.some(function (v) { return v < 0; })) {
      if (user.role !== 'admin') fail('ยอดต้องไม่ติดลบ — ถ้าบันทึกผิด แจ้ง PPC ให้แก้ไข');
    }
    var patch = { updatedAt: nowIso() };
    var itemLogs = [];
    if (s.items.length && Array.isArray(data.items)) {
      // บันทึกยอดแยกรายการย่อย (ยก / กรอบ / ชิ้นส่วน)
      good = 0; waste = 0;
      data.items.forEach(function (r) {
        var it = s.items[num(r.i)];
        if (!it) return;
        var g = Math.max(num(r.good), -it.good), w = Math.max(num(r.waste), -it.waste);
        var wasDone = it.done;
        it.good += g; it.waste += w;
        if (r.done !== undefined) it.done = r.done === true || r.done === 'true';
        if (g || w || it.done !== wasDone) itemLogs.push({ name: it.name, good: g, waste: w, done: it.done && !wasDone });
        good += g; waste += w;
      });
      patch.items = JSON.stringify(s.items);
      patch.goodQty = s.items.reduce(function (a, it) { return a + it.good; }, 0);
      patch.wasteQty = s.items.reduce(function (a, it) { return a + it.waste; }, 0);
      patch.doneSigs = s.items.filter(function (it) { return it.done; }).reduce(function (a, it) { return a + sigCount(it.name); }, 0);
      sigs = patch.doneSigs - s.doneSigs;
      if (!itemLogs.length && !str(data.note) && !data.complete) fail('กรุณากรอกยอด');
    } else {
      if (!good && !waste && !sigs && !str(data.note) && !data.complete) fail('กรุณากรอกยอด');
      good = Math.max(good, -s.goodQty); waste = Math.max(waste, -s.wasteQty); sigs = Math.max(sigs, -s.doneSigs);
      patch.goodQty = s.goodQty + good; patch.wasteQty = s.wasteQty + waste; patch.doneSigs = s.doneSigs + sigs;
    }
    if (s.stage === 'ready') { patch.status = 'in_progress'; patch.assignee = user.username; patch.startedAt = nowIso(); }
    if (itemLogs.length) {
      itemLogs.forEach(function (l, i) { addLog(user, s, 'output', l.good, l.waste, l.done ? 1 : 0, i === 0 ? str(data.note) : '', l.name); });
    } else if (good || waste || sigs || str(data.note)) addLog(user, s, 'output', good, waste, sigs, str(data.note));
    if (data.complete) { patch.status = 'done'; patch.finishedAt = nowIso(); addLog(user, s, 'done', 0, 0, 0, ''); }
    store.update('Steps', 'stepId', stepId, patch);
    refreshJobStatus(s.jobId);
    return true;
  };

  api.completeStep = function (token, stepId) {
    return api.logProduction(token, stepId, { complete: true });
  };

  api.reopenStep = function (token, stepId) {
    var user = auth(token);
    var s = getStepForUser(user, stepId);
    store.update('Steps', 'stepId', stepId, { status: 'in_progress', finishedAt: '', updatedAt: nowIso() });
    addLog(user, s, 'reopen', 0, 0, 0, '');
    refreshJobStatus(s.jobId);
    return true;
  };

  api.skipStep = function (token, stepId, skip) {
    var user = auth(token, { admin: true });
    var s = getStepForUser(user, stepId);
    store.update('Steps', 'stepId', stepId, { status: skip ? 'skipped' : 'pending', updatedAt: nowIso() });
    addLog(user, s, skip ? 'skip' : 'unskip', 0, 0, 0, '');
    refreshJobStatus(s.jobId);
    return true;
  };

  api.overview = function (token) {
    auth(token, { admin: true });
    var jobs = byKey(store.read('Jobs').map(function (j) { return normJob(j); }), 'jobId');
    var steps = stepsByJob();
    var counts = {};
    departments().forEach(function (d) { counts[d.code] = { upcoming: 0, ready: 0, in_progress: 0, done: 0 }; });
    Object.keys(steps).forEach(function (jobId) {
      var j = jobs[jobId];
      if (!j || j.status === 'cancelled' || j.status === 'planning') return;
      steps[jobId].forEach(function (s) {
        var c = counts[s.dept]; if (!c || s.dupWait) return;
        if (s.stage === 'done') { if (j.status !== 'completed') c.done++; } else if (c[s.stage] !== undefined) c[s.stage]++;
      });
    });
    return counts;
  };

  /** หน้ามอนิเตอร์สำหรับ PPC: แต่ละแผนก/เครื่อง กำลังทำงานอะไร มีงานอะไรรอ และยอดผลิตวันนี้ */
  /**
   * มอนิเตอร์การผลิต — admin ไม่ส่ง code = ทุกแผนก
   * ส่ง code (หรือผู้ใช้แผนก ซึ่งดูได้เฉพาะแผนกตัวเอง) = มอนิเตอร์ของแผนกเดียว พร้อมยอดรายชั่วโมง/รายเครื่อง/รายคน และความเคลื่อนไหวล่าสุด
   */
  api.monitor = function (token, code) {
    var me = auth(token);
    var one = me.role === 'admin' ? str(code) : me.dept;
    if (!one && me.role !== 'admin') fail('เฉพาะผู้ดูแลระบบ (PPC) เท่านั้น');
    var jobs = byKey(store.read('Jobs').map(function (j) { return normJob(j); }), 'jobId');
    var steps = stepsByJob();
    var today = new Date(); today.setHours(0, 0, 0, 0);
    var t0 = today.getTime();
    var last = {}, out = {}, todayLogs = [];
    store.read('Logs').forEach(function (l) {
      var at = new Date(l.at).getTime();
      if (!last[l.stepId] || at > last[l.stepId].t) last[l.stepId] = { t: at, at: l.at, user: l.username, action: l.action, item: l.item || '' };
      if (at >= t0 && l.action === 'output') {
        var o = out[l.dept] = out[l.dept] || { good: 0, waste: 0, logs: 0 };
        o.good += num(l.good); o.waste += num(l.waste); o.logs++;
      }
      if (one && at >= t0 && l.dept === one) todayLogs.push(l);
    });
    var depts = one ? departments().filter(function (d) { return d.code === one; })
      : departments().filter(function (d) { return d.active && d.kind !== 'plan' && d.kind !== 'support'; });
    if (one && !depts.length) fail('ไม่พบแผนก');
    var res = {}, sc = staffCount();
    depts.forEach(function (d) { res[d.code] = { dept: d.code, working: [], ready: [], upcoming: [], doneToday: 0, today: out[d.code] || { good: 0, waste: 0, logs: 0 }, staff: sc[d.code] || 0, headcount: d.headcount || 0 }; });
    function brief(s, j, all) {
      var items = s.items || [];
      var cur = items.filter(function (it) { return !it.done; })[0];
      var next = all.filter(function (o) { return o.seq > s.seq; });
      return {
        stepId: s.stepId, jobId: j.jobId, jobNo: j.jobNo, jobName: j.jobName, customer: j.customer, dueDate: j.dueDate, priority: j.priority,
        onHold: j.status === 'hold', subtype: s.subtype, assignee: s.assignee, startedAt: s.startedAt, unit: s.unit,
        goodQty: s.goodQty, wasteQty: s.wasteQty, targetQty: s.targetQty, wasteAllow: s.wasteAllow,
        itemsDone: items.filter(function (it) { return it.done; }).length, itemsTotal: items.length, currentItem: cur ? cur.name : '',
        waitingFor: s.waitingFor || [], last: last[s.stepId] || null, paper: s.paper || null,
        nextDepts: next.length ? next.filter(function (o) { return o.seq === next[0].seq; }).map(function (o) { return o.dept; }) : []
      };
    }
    Object.keys(steps).forEach(function (jobId) {
      var j = jobs[jobId];
      if (!j || j.status === 'cancelled' || j.status === 'completed' || j.status === 'planning') return;
      steps[jobId].forEach(function (s) {
        var r = res[s.dept]; if (!r) return;
        if (s.stage === 'in_progress') r.working.push(brief(s, j, steps[jobId]));
        else if (s.stage === 'ready') r.ready.push(brief(s, j, steps[jobId]));
        else if (s.stage === 'upcoming' && !s.dupWait) r.upcoming.push(brief(s, j, steps[jobId]));
        else if (s.stage === 'done' && s.finishedAt && new Date(s.finishedAt).getTime() >= t0) r.doneToday++;
      });
    });
    // งานที่เสร็จทั้งงานแล้ววันนี้ ยังนับในยอด "ปิดวันนี้"
    Object.keys(steps).forEach(function (jobId) {
      var j = jobs[jobId];
      if (!j || j.status !== 'completed') return;
      steps[jobId].forEach(function (s) { var r = res[s.dept]; if (r && s.stage === 'done' && s.finishedAt && new Date(s.finishedAt).getTime() >= t0) r.doneToday++; });
    });
    function sortFn(a, b) { return (num(b.priority) - num(a.priority)) || String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')); }
    if (one) {
      var r1 = res[one];
      r1.working.sort(sortFn); r1.ready.sort(sortFn); r1.upcoming.sort(sortFn);
      var stepMap = {}; Object.keys(steps).forEach(function (k) { steps[k].forEach(function (s) { stepMap[s.stepId] = s; }); });
      var names = {}; store.read('Users').forEach(function (u) { names[u.username] = str(u.displayName) || u.username; });
      var hourly = [], byMachine = {}, byUser = {};
      for (var h = 0; h < 24; h++) hourly.push({ good: 0, waste: 0 });
      todayLogs.sort(function (a, b) { return String(a.at).localeCompare(String(b.at)); });
      todayLogs.forEach(function (l) {
        var st = stepMap[l.stepId] || {}, sub = str(st.subtype);
        if (l.action === 'output') {
          var hr = hourly[new Date(l.at).getHours()]; hr.good += num(l.good); hr.waste += num(l.waste);
          var m = byMachine[sub] = byMachine[sub] || { good: 0, waste: 0, logs: 0 }; m.good += num(l.good); m.waste += num(l.waste); m.logs++;
        }
        var u = byUser[l.username] = byUser[l.username] || { username: l.username, name: names[l.username] || l.username, good: 0, waste: 0, logs: 0, lastAt: '' };
        if (l.action === 'output') { u.good += num(l.good); u.waste += num(l.waste); }
        u.logs++; u.lastAt = l.at;
      });
      r1.hourly = hourly;
      r1.byMachine = byMachine;
      r1.byUser = Object.keys(byUser).map(function (k) { return byUser[k]; }).sort(function (a, b) { return b.good - a.good; });
      r1.feed = todayLogs.slice(-15).reverse().map(function (l) {
        var j = jobs[l.jobId] || {}, st = stepMap[l.stepId] || {};
        return { at: l.at, action: l.action, user: names[l.username] || l.username, jobId: l.jobId, jobNo: j.jobNo || '', jobName: j.jobName || '', subtype: str(st.subtype), item: l.item || '', good: num(l.good), waste: num(l.waste), note: str(l.note) };
      });
      return { depts: [r1] };
    }
    var planning = store.read('Jobs').map(function (j) { return normJob(j); }).filter(function (j) { return j.status === 'planning'; });
    return {
      depts: depts.map(function (d) {
        var r = res[d.code];
        r.working.sort(sortFn); r.ready.sort(sortFn); r.upcoming.sort(sortFn);
        return r;
      }),
      planning: planning.length,
      planningUrgent: planning.filter(function (j) { return j.dueDate && new Date(j.dueDate).getTime() - Date.now() < 3 * 864e5; }).length
    };
  };

  // ----- AI (Google Gemini — ใช้ API key ฟรีจาก Google AI Studio) -----
  function aiConfig() {
    return {
      key: str(store.getSecret('GEMINI_API_KEY')),
      model: str(store.getSecret('GEMINI_MODEL')) || DEFAULT_AI_MODEL
    };
  }

  /** เรียก Gemini generateContent คืนค่าข้อความคำตอบ */
  function gemini(parts, opts) {
    opts = opts || {};
    var cfg = aiConfig();
    if (!cfg.key) fail('ยังไม่ได้ตั้งค่า Gemini API key (admin ตั้งได้ที่เมนู "ตั้งค่าการอ่าน PDF / AI")');
    var body = {
      contents: opts.contents || [{ role: 'user', parts: parts }],
      generationConfig: { temperature: opts.temperature === undefined ? 0.2 : opts.temperature }
    };
    if (opts.system) body.systemInstruction = { parts: [{ text: opts.system }] };
    if (opts.json) body.generationConfig.responseMimeType = 'application/json';
    var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(cfg.model) + ':generateContent';
    var res = store.httpPost(url, { 'x-goog-api-key': cfg.key }, body);
    var data = {};
    try { data = JSON.parse(res.text || '{}'); } catch (e) { data = {}; }
    if (!res.status) fail('เชื่อมต่อ Google Gemini ไม่ได้ (หน้าทดลองบางแห่งไม่อนุญาตให้ติดต่อเว็บภายนอก — AI จะใช้ได้เมื่อติดตั้งบน Google Apps Script)');
    if (res.status === 429) fail('โควตา AI ฟรีเต็มชั่วคราว กรุณารอสักครู่ (ประมาณ 1 นาที) แล้วลองใหม่');
    if (res.status === 400 && /API key/i.test(res.text || '')) fail('Gemini API key ไม่ถูกต้อง');
    if (res.status === 403) fail('API key ไม่มีสิทธิ์ใช้งาน Gemini (ตรวจสอบที่ Google AI Studio)');
    if (res.status === 404) fail('ไม่พบรุ่นโมเดล "' + cfg.model + '" — แก้ชื่อรุ่นในหน้าตั้งค่า AI');
    if (res.status !== 200) fail('AI ตอบกลับผิดพลาด (' + res.status + '): ' + ((data.error && data.error.message) || '').slice(0, 200));
    var cand = data.candidates && data.candidates[0];
    var text = cand && cand.content && cand.content.parts ? cand.content.parts.map(function (p) { return p.text || ''; }).join('') : '';
    if (!text) fail('AI ไม่ได้ให้คำตอบ' + (cand && cand.finishReason ? ' (' + cand.finishReason + ')' : ''));
    return text;
  }

  function parseJsonLoose(text) {
    var t = String(text).replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '').trim();
    try { return JSON.parse(t); } catch (e) {
      var m = t.match(/\{[\s\S]*\}/);
      if (m) return JSON.parse(m[0]);
      throw e;
    }
  }

  function isoDate(v) {
    v = str(v);
    var m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!m) return '';
    var y = Number(m[1]); if (y > 2400) y -= 543;
    return y + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
  }

  api.aiStatus = function (token) {
    auth(token);
    var cfg = aiConfig();
    return { enabled: !!cfg.key, model: cfg.model, keyHint: cfg.key ? '••••' + cfg.key.slice(-4) : '' };
  };

  api.saveAiConfig = function (token, cfg) {
    auth(token, { admin: true });
    if (cfg.apiKey !== undefined && str(cfg.apiKey)) store.setSecret('GEMINI_API_KEY', str(cfg.apiKey));
    if (cfg.clearKey) store.setSecret('GEMINI_API_KEY', '');
    if (cfg.model !== undefined) store.setSecret('GEMINI_MODEL', str(cfg.model));
    return api.aiStatus(token);
  };

  api.aiTest = function (token) {
    auth(token, { admin: true });
    var t = gemini([{ text: 'ตอบสั้นๆ ว่า "เชื่อมต่อสำเร็จ"' }], { temperature: 0 });
    return { ok: true, reply: t.slice(0, 200), model: aiConfig().model };
  };

  /** ให้ AI อ่านใบสั่ง PDF (รองรับไฟล์สแกน) แล้วคืนข้อมูลงาน + ขั้นตอนแยกแผนก */
  api.aiParsePdf = function (token, pdfBase64, extractedText) {
    auth(token, { admin: true });
    if (!pdfBase64 && !str(extractedText)) fail('ไม่มีไฟล์ให้อ่าน');
    var depts = departments().filter(function (d) { return d.active && d.kind !== 'plan' && d.kind !== 'support'; });
    var deptList = depts.map(function (d) {
      return '- ' + d.code + ': ' + d.name + ' (ชนิด ' + d.kind + (d.subtypes ? '; ตัวเลือกย่อย: ' + d.subtypes : '') +
        (d.keywords ? '; คำที่มักพบ: ' + d.keywords : '') + '; หน่วย ' + (d.unit || '-') + ')';
    }).join('\n');
    var prompt = [
      'คุณเป็นผู้ช่วย PPC ของโรงพิมพ์ อ่านใบสั่งผลิตที่แนบมา แล้วตอบเป็น JSON เท่านั้น ตามโครงสร้างนี้:',
      '{"job":{"jobNo":"","jobName":"","customer":"","openDate":"YYYY-MM-DD","dueDate":"YYYY-MM-DD","qty":0,"unit":"","size":"","pages":"","paper":"","colors":"","note":""},',
      ' "steps":[{"seq":1,"dept":"รหัสแผนก","subtype":"","detail":"","targetQty":0,"targetSigs":0,"wasteAllow":0,"unit":"","paperType":"","paperBrand":"","paperSize":"","reams":0,',
      '   "items":[{"name":"","target":0,"allow":0,"sheets":0,"after":0,"unit":"","info":""}]}]}',
      'กติกา:',
      '- jobNo = เลขที่ใบสั่ง/เลขที่งาน (Job No.), openDate = วันที่เปิดใบสั่ง, dueDate = วันกำหนดส่งลูกค้า',
      '- วันที่ให้แปลงเป็น ค.ศ. รูปแบบ YYYY-MM-DD (ถ้าเป็น พ.ศ. ให้ลบ 543) ถ้าไม่พบให้เป็น ""',
      '- steps = แผนกที่งานนี้ต้องผ่าน เรียงตามลำดับการผลิตจริง seq เริ่มที่ 1; แผนกที่ทำพร้อมกันได้ให้ใช้ seq เดียวกัน (เช่น ออดิมา กับ เพลท หลังกราฟฟิค)',
      '- dept ต้องเป็นรหัสจากรายการนี้เท่านั้น:', deptList,
      '- subtype ต้องเลือกจาก "ตัวเลือกย่อย" ของแผนกนั้น (ถ้าไม่ชัดเจนให้เป็น "")',
      '- detail = คำสั่งงาน/รายละเอียดที่เกี่ยวกับแผนกนั้นจากใบสั่ง (ภาษาไทย สั้นกระชับ)',
      '- แผนกพิมพ์: แยก items 1 รายการต่อ 1 ยก (name เช่น "ยก 1 · ปก"), sheets = แผ่นพิมพ์, allow = เผื่อพิมพ์, after = เผื่อหลัง,',
      '  target = sheets + after (ยอดดีที่ต้องได้), info = สี/ลักษณะการพิมพ์/กระดาษ/ขนาดแผ่น; targetSigs = จำนวนยก',
      '- แผนกเพลท: แยก items ตามแถว นับหน่วยเป็น "กรอบ" (เช่น "4 แผ่น / 1 กรอบ" -> target = 1, info = "4 แผ่น/กรอบ ..."), unit = "กรอบ"',
      '- แผนกหลังพิมพ์ (เคลือบ ไดคัท ตัด): items ตามส่วนประกอบ target = แผ่นพิมพ์, allow = เผื่อหลัง',
      '- แผนกพับ: targetSigs = จำนวนยกพับ',
      '- แผนกจัดซื้อ: paperType (ชนิด+แกรม), paperBrand (ยี่ห้อ), paperSize (ขนาดที่สั่ง เช่น 31x43), reams (จำนวนรีม)',
      '- ตัวเลขที่ไม่ทราบให้เป็น 0 ห้ามเดาข้อมูลที่ไม่มีในเอกสาร'
    ].join('\n');
    var parts = [];
    if (pdfBase64) parts.push({ inline_data: { mime_type: 'application/pdf', data: pdfBase64 } });
    if (str(extractedText)) parts.push({ text: 'ข้อความที่ดึงได้จาก PDF (อาจมีวรรณยุกต์เพี้ยน):\n' + str(extractedText).slice(0, 20000) });
    parts.push({ text: prompt });
    var raw = gemini(parts, { json: true, temperature: 0.1 });
    var out;
    try { out = parseJsonLoose(raw); } catch (e) { fail('AI ตอบกลับในรูปแบบที่อ่านไม่ได้ กรุณาลองใหม่'); }
    var j = out.job || {};
    var job = {
      jobNo: str(j.jobNo), jobName: str(j.jobName), customer: str(j.customer), openDate: isoDate(j.openDate),
      dueDate: isoDate(j.dueDate), qty: num(j.qty) || '', unit: str(j.unit), size: str(j.size), pages: str(j.pages),
      paper: str(j.paper), colors: str(j.colors), note: str(j.note)
    };
    var byCode = byKey(depts, 'code');
    var steps = (out.steps || []).filter(function (s) { return byCode[str(s.dept).toUpperCase()]; }).map(function (s, i) {
      var d = byCode[str(s.dept).toUpperCase()];
      var subs = d.subtypes ? d.subtypes.split(',').map(function (x) { return x.trim(); }) : [];
      function n0(v) { return num(v) || ''; }
      return {
        items: normItems(s.items).map(function (it) { it.good = 0; it.waste = 0; it.done = false; return it; }),
        seq: num(s.seq) || i + 1, dept: d.code, subtype: subs.indexOf(str(s.subtype)) >= 0 ? str(s.subtype) : '',
        detail: str(s.detail), unit: str(s.unit) || d.unit, targetQty: n0(s.targetQty), targetSigs: n0(s.targetSigs),
        wasteAllow: n0(s.wasteAllow), paperType: str(s.paperType), paperBrand: str(s.paperBrand), paperSize: str(s.paperSize), reams: n0(s.reams)
      };
    });
    steps.sort(function (a, b) { return a.seq - b.seq; });
    return { job: job, steps: steps, model: aiConfig().model };
  };

  /** สรุปข้อมูลงานเป็นข้อความสั้นๆ ให้ AI ใช้ตอบ — จำกัดตามสิทธิ์ผู้ใช้ */
  /** สรุปเครื่องจักร/จำนวนคนต่อแผนก ให้ AI (ไม่ส่งรายชื่อพนักงาน) */
  function factoryContext() {
    var ms = machines(), sc = staffCount();
    return departments().filter(function (d) { return d.active && d.kind !== 'plan'; }).map(function (d) {
      var mm = ms.filter(function (m) { return m.dept === d.code && m.active; });
      return '- ' + d.name + (d.division ? ' [' + d.division + ']' : '') + ': คน ' + (sc[d.code] || 0) + (d.headcount ? '/' + d.headcount + ' ตามแผน' : '') +
        (mm.length ? ' | เครื่อง: ' + mm.map(function (m) {
          return m.machine + (m.rate ? ' (' + m.rate + ' ' + (m.unit || '') + ' ' + (m.method || '') + (m.minPeople ? ', คนขั้นต่ำ ' + m.minPeople : '') + ')' : '');
        }).join(', ') : '');
    }).join('\n');
  }

  function chatContext(user) {
    var deptMap = byKey(departments(), 'code');
    function dn(c) { return (deptMap[c] && deptMap[c].name) || c; }
    var stageTh = { upcoming: 'รอขั้นก่อนหน้า', ready: 'พร้อมผลิต', in_progress: 'กำลังผลิต', done: 'เสร็จ', skipped: 'ข้าม' };
    var statusTh = { active: 'กำลังดำเนินการ', completed: 'เสร็จสมบูรณ์', hold: 'พักงาน', cancelled: 'ยกเลิก', planning: 'รอลงแผนผลิต (แผนกยังไม่เห็น)' };
    var steps = stepsByJob();
    var recent = Date.now() - 14 * 864e5;
    var jobs = store.read('Jobs').map(function (j) { return normJob(j); }).filter(function (j) {
      if (j.status === 'completed' || j.status === 'cancelled') return new Date(j.updatedAt || 0).getTime() > recent;
      return true;
    });
    if (user.role !== 'admin') {
      jobs = jobs.filter(function (j) { return j.status !== 'planning' && (steps[j.jobId] || []).some(function (s) { return s.dept === user.dept; }); });
    }
    jobs.sort(function (a, b) { return (a.dueDate || '9999').localeCompare(b.dueDate || '9999'); });
    jobs = jobs.slice(0, 150);
    return jobs.map(function (j) {
      var lines = ['งาน ' + (j.jobNo || '-') + ' | ' + j.jobName + ' | ลูกค้า: ' + j.customer + ' | เปิดใบสั่ง: ' + (j.openDate || '-') +
        ' | กำหนดส่ง: ' + (j.dueDate || '-') + ' | จำนวน: ' + j.qty + ' ' + j.unit + ' | สถานะงาน: ' + (statusTh[j.status] || j.status) +
        (num(j.priority) > 0 ? ' | ด่วน' : '') + (j.paper ? ' | กระดาษ: ' + j.paper : '') + (j.note ? ' | หมายเหตุ: ' + j.note : '')];
      (steps[j.jobId] || []).forEach(function (s) {
        var own = user.role === 'admin' || s.dept === user.dept;
        if (!own) return; // พนักงานแผนก: ไม่ส่งข้อมูลของแผนกอื่นให้ AI
        var t = '  ' + s.seq + '. ' + dn(s.dept) + (s.subtype ? ' (' + s.subtype + ')' : '') + ': ' + (stageTh[s.stage] || s.stage);
        if (own) {
          t += ' | ดี ' + s.goodQty + (s.targetQty ? '/' + s.targetQty : '') + ' ' + (s.unit || '') + ' เสีย ' + s.wasteQty +
            (s.targetSigs ? ' | ยก ' + s.doneSigs + '/' + s.targetSigs : '') + (s.wasteAllow ? ' | เผื่อเสีย ' + s.wasteAllow : '') +
            (s.reams ? ' | กระดาษ ' + s.paperType + ' ' + s.paperBrand + ' ' + s.paperSize + ' ' + s.reams + ' รีม' : '') +
            (s.assignee ? ' | ผู้รับงาน ' + s.assignee : '') + (s.detail ? ' | รายละเอียด: ' + s.detail.replace(/\s+/g, ' ').slice(0, 150) : '');
          s.items.slice(0, 20).forEach(function (it) {
            t += '\n     - ' + it.name + ': ดี ' + it.good + (it.target ? '/' + it.target : '') + ' ' + (it.unit || '') + ' เสีย ' + it.waste +
              (it.allow ? ' (เผื่อ ' + it.allow + ')' : '') + (it.done ? ' [เสร็จ]' : '');
          });
        }
        if (user.role !== 'admin' && s.waitingFor.length) t += ' | รอแผนก: ' + s.waitingFor.map(dn).join(', ');
        lines.push(t);
      });
      return lines.join('\n');
    }).join('\n');
  }

  /** แชทถาม AI เกี่ยวกับงาน — messages = [{role:'user'|'model', text:''}] */
  /**
   * ผู้ช่วยในระบบ (ไม่ใช้ AI) — ใช้เมื่อยังไม่ได้ตั้งค่า Gemini: ตอบคำถามที่พบบ่อยจากข้อมูลจริงในระบบ
   * เลขที่งาน / ชื่องาน / ลูกค้า, กำหนดส่ง, งานของแต่ละแผนก, ภาพรวมงานค้าง, ยอดเสีย, สั่งกระดาษ, ยอดวันนี้, งานรอลงแผน
   */
  function localChat(user, q) {
    var ql = str(q).toLowerCase(), admin = user.role === 'admin';
    var depts = departments(), deptMap = byKey(depts, 'code');
    function dn(c) { return (deptMap[c] && deptMap[c].name) || c; }
    var stageTh = { upcoming: 'รอขั้นก่อนหน้า', ready: 'พร้อมผลิต', in_progress: 'กำลังผลิต', done: 'เสร็จ', skipped: 'ข้าม' };
    var steps = stepsByJob();
    var jobs = store.read('Jobs').map(function (j) { return normJob(j); }).filter(function (j) { return j.status !== 'cancelled'; });
    if (!admin) jobs = jobs.filter(function (j) { return j.status !== 'planning' && (steps[j.jobId] || []).some(function (s) { return s.dept === user.dept; }); });
    var live = jobs.filter(function (j) { return j.status !== 'completed' && j.status !== 'planning'; });
    var t0 = new Date(); t0.setHours(0, 0, 0, 0);
    function dleft(j) { if (!j.dueDate) return null; var t = new Date(String(j.dueDate).slice(0, 10) + 'T00:00:00'); return isNaN(t) ? null : Math.round((t - t0) / 864e5); }
    function fd(iso) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(iso)); return m ? Number(m[3]) + '/' + Number(m[2]) + '/' + (Number(m[1]) + 543) : '-'; }
    function dueTxt(j) { var d = dleft(j); return !j.dueDate ? 'ไม่ระบุกำหนดส่ง' : 'ส่ง ' + fd(j.dueDate) + (d === null ? '' : d < 0 ? ' (เลยกำหนด ' + (-d) + ' วัน)' : d === 0 ? ' (วันนี้)' : ' (อีก ' + d + ' วัน)'); }
    function link(j) { return '[' + (j.jobNo || j.jobName || 'งาน') + '](#/job/' + j.jobId + ')'; }
    function where(j) {
      if (j.status === 'completed') return 'เสร็จทั้งงานแล้ว';
      if (j.status === 'planning') return 'รอลงแผนผลิต';
      var st = steps[j.jobId] || [], w = st.filter(function (s) { return s.stage === 'in_progress'; }), r = st.filter(function (s) { return s.stage === 'ready'; });
      var out = [];
      if (w.length) out.push('กำลังผลิตที่ ' + w.map(function (s) { return dn(s.dept); }).join(', '));
      if (r.length) out.push('พร้อมผลิตที่ ' + r.map(function (s) { return dn(s.dept); }).join(', '));
      return out.join(' · ') || (j.status === 'hold' ? 'พักงาน' : 'รอขั้นก่อนหน้า');
    }
    function line(j) { return '• ' + link(j) + ' ' + j.jobName + (j.customer ? ' — ' + j.customer : '') + ' · ' + dueTxt(j) + ' · ' + where(j) + (num(j.priority) > 0 ? ' 🔥' : ''); }
    function list(arr, max) { max = max || 15; return arr.slice(0, max).map(line).join('\n') + (arr.length > max ? '\n…และอีก ' + (arr.length - max) + ' งาน' : ''); }
    function byDue(a, b) { return String(a.dueDate || '9999').localeCompare(String(b.dueDate || '9999')); }
    function detail(j) {
      var out = ['**' + (j.jobNo || '-') + '** ' + j.jobName + ' ' + link(j).replace(/^\[[^\]]*\]/, '[เปิดงาน]'),
        'ลูกค้า: ' + (j.customer || '-') + ' · จำนวน ' + fmtNum(j.qty) + ' ' + j.unit + ' · ' + dueTxt(j),
        'สถานะ: ' + where(j)];
      (steps[j.jobId] || []).forEach(function (s) {
        if (!admin && s.dept !== user.dept) { out.push(s.seq + '. ' + dn(s.dept) + ': ' + stageTh[s.stage]); return; }
        out.push(s.seq + '. ' + dn(s.dept) + (s.subtype ? ' (' + s.subtype + ')' : '') + ': **' + stageTh[s.stage] + '**' +
          (s.goodQty || s.targetQty ? ' · ดี ' + fmtNum(s.goodQty) + (s.targetQty ? '/' + fmtNum(s.targetQty) : '') + ' ' + (s.unit || '') : '') + (s.wasteQty ? ' · เสีย ' + fmtNum(s.wasteQty) : '') +
          (s.stage === 'upcoming' && s.waitingFor.length ? ' · รอ ' + s.waitingFor.map(dn).join(', ') : ''));
      });
      return out.join('\n');
    }
    function fmtNum(n) { n = num(n); return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
    var has = function (re) { return re.test(ql); };

    // 1) เลขที่งาน / ชื่องาน / ลูกค้า
    var hit = jobs.filter(function (j) { return j.jobNo && j.jobNo.length >= 3 && ql.indexOf(j.jobNo.toLowerCase()) >= 0; });
    if (!hit.length) hit = jobs.filter(function (j) { return (j.jobName.length >= 4 && ql.indexOf(j.jobName.toLowerCase()) >= 0) || (j.customer.length >= 4 && ql.indexOf(j.customer.toLowerCase()) >= 0); });
    if (hit.length) return hit.slice(0, 3).map(detail).join('\n\n') + (hit.length > 3 ? '\n\n…พบอีก ' + (hit.length - 3) + ' งาน ระบุเลขที่งานให้ชัดขึ้นได้' : '');

    // 2) งานรอลงแผน
    if (admin && has(/รอลงแผน|ยังไม่ลงแผน|ลงแผน|inbox/)) {
      var pl = jobs.filter(function (j) { return j.status === 'planning'; }).sort(byDue);
      return pl.length ? '📥 งานที่ยังไม่ลงแผนผลิต **' + pl.length + ' งาน** (แผนกยังไม่เห็น)\n' + list(pl) : '✅ ไม่มีงานรอลงแผน';
    }
    // 3) กำหนดส่ง / ล่าช้า / ด่วน
    if (has(/กำหนดส่ง|ใกล้|เลยกำหนด|ล่าช้า|ช้า|ด่วน|ส่งลูกค้า|late|due/)) {
      var late = live.filter(function (j) { var d = dleft(j); return d !== null && d < 0; }).sort(byDue);
      var soon = live.filter(function (j) { var d = dleft(j); return d !== null && d >= 0 && d <= 3; }).sort(byDue);
      var urg = live.filter(function (j) { return num(j.priority) > 0 && late.indexOf(j) < 0 && soon.indexOf(j) < 0; }).sort(byDue);
      var out = [];
      out.push(late.length ? '⚠️ **เลยกำหนดส่งแล้ว ' + late.length + ' งาน**\n' + list(late) : '✅ ไม่มีงานที่เลยกำหนดส่ง');
      out.push(soon.length ? '⏰ **ต้องส่งภายใน 3 วัน ' + soon.length + ' งาน**\n' + list(soon) : '✅ ไม่มีงานที่ต้องส่งภายใน 3 วัน');
      if (urg.length) out.push('🔥 **งานด่วนอื่นๆ ' + urg.length + ' งาน**\n' + list(urg, 8));
      return out.join('\n\n');
    }
    // 3.5) งานแยกตามหมวด ก่อนพิมพ์ / พิมพ์ / หลังพิมพ์ / จัดส่ง-ส่งซัพ
    if (has(/หมวด|ก่อนพิมพ์|หลังพิมพ์|pre.?press|post.?press|ส่งซัพ|ส่งจ้าง/)) {
      var PN = { pre: '🎨 ก่อนพิมพ์ (Pre-Press)', press: '🖨️ พิมพ์ (Press)', post: '✂️ หลังพิมพ์ (Post-Press)', ship: '🚚 จัดส่ง-ส่งซัพ' };
      var want = has(/ก่อนพิมพ์|pre.?press/) ? 'pre' : has(/หลังพิมพ์|post.?press/) ? 'post' : has(/ส่งซัพ|ส่งจ้าง|จัดส่ง/) ? 'ship' : has(/หมวดพิมพ์|press/) ? 'press' : '';
      var cnt = {}, jobsIn = {};
      live.forEach(function (j) {
        var st = steps[j.jobId] || [], firstPress = null;
        st.forEach(function (s) { if (deptMap[s.dept] && deptMap[s.dept].phase === 'press' && (firstPress === null || s.seq < firstPress)) firstPress = s.seq; });
        st.forEach(function (s) {
          if (s.stage !== 'ready' && s.stage !== 'in_progress') return;
          var ph = (deptMap[s.dept] && deptMap[s.dept].phase) || 'post';
          if (ph === 'post' && s.dept === 'CUT' && (/เข้าเครื่อง/.test(s.subtype) || (firstPress !== null && s.seq < firstPress))) ph = 'pre';
          var c = cnt[ph] = cnt[ph] || { ready: 0, prog: 0, d: {} };
          if (s.stage === 'ready') c.ready++; else c.prog++;
          c.d[s.dept] = (c.d[s.dept] || 0) + 1;
          (jobsIn[ph] = jobsIn[ph] || []).indexOf(j) < 0 && jobsIn[ph].push(j);
        });
      });
      if (want) {
        var arr = (jobsIn[want] || []).sort(byDue);
        return arr.length ? '**' + PN[want] + '** มีงานพร้อม/กำลังผลิต **' + arr.length + ' งาน**\n' + list(arr) : '✅ ตอนนี้ไม่มีงานค้างในหมวด ' + PN[want];
      }
      return '🧭 **ขั้นตอนที่พร้อม/กำลังผลิต แยกตามหมวด**\n' + PHASE_KEYS.map(function (k) {
        var c = cnt[k]; if (!c) return '• ' + PN[k] + ': ว่าง';
        return '• ' + PN[k] + ': กำลังผลิต **' + c.prog + '** · รอดึง ' + c.ready + ' (' + Object.keys(c.d).map(function (x) { return dn(x) + ' ' + c.d[x]; }).join(', ') + ')';
      }).join('\n') + '\n\nพิมพ์ เช่น "หลังพิมพ์" เพื่อดูรายชื่องานในหมวดนั้น';
    }
    // 4) ยอดเสียเกินเผื่อเสีย
    if (has(/เสีย|waste/)) {
      var over = [];
      live.concat(jobs.filter(function (j) { return j.status === 'completed'; })).forEach(function (j) {
        (steps[j.jobId] || []).forEach(function (s) {
          if (!admin && s.dept !== user.dept) return;
          if (num(s.wasteAllow) > 0 && num(s.wasteQty) > num(s.wasteAllow)) over.push('• ' + link(j) + ' ' + j.jobName + ' · ' + dn(s.dept) + ': เสีย **' + fmtNum(s.wasteQty) + '** เกินเผื่อเสีย ' + fmtNum(s.wasteAllow) + ' (เกิน ' + fmtNum(s.wasteQty - s.wasteAllow) + ' ' + (s.unit || '') + ')');
          else (s.items || []).forEach(function (it) { if (num(it.allow) > 0 && num(it.waste) > num(it.allow)) over.push('• ' + link(j) + ' · ' + dn(s.dept) + ' · ' + it.name + ': เสีย **' + fmtNum(it.waste) + '** เกินเผื่อ ' + fmtNum(it.allow)); });
        });
      });
      return over.length ? '❌ **ยอดเสียเกินเผื่อเสีย ' + over.length + ' รายการ**\n' + over.slice(0, 20).join('\n') : '✅ ไม่มีขั้นตอนที่ยอดเสียเกินเผื่อเสีย';
    }
    // 5) สั่งกระดาษ
    if (has(/กระดาษ|จัดซื้อ|สั่งซื้อ|รีม/)) {
      var pur = [];
      live.concat(jobs.filter(function (j) { return j.status === 'planning'; })).forEach(function (j) {
        (steps[j.jobId] || []).forEach(function (s) {
          if (deptMap[s.dept] && deptMap[s.dept].kind === 'purchase' && s.stage !== 'done' && s.stage !== 'skipped')
            pur.push('• ' + link(j) + ' ' + j.jobName + ' · ' + [s.paperType, s.paperBrand, s.paperSize].filter(Boolean).join(' / ') + (s.reams ? ' · **' + fmtNum(s.reams) + ' รีม**' : '') + ' · ' + (j.status === 'planning' ? 'รอลงแผน' : stageTh[s.stage]) + ' · ' + dueTxt(j));
        });
      });
      return pur.length ? '🧾 **งานที่ยังต้องสั่งกระดาษ ' + pur.length + ' รายการ**\n' + pur.slice(0, 20).join('\n') + '\n\nขั้นตอนหลังจัดซื้อ/สั่งกระดาษเริ่มทำได้เลย ไม่ต้องรอจัดซื้อเสร็จ' : '✅ ไม่มีงานที่ค้างสั่งกระดาษ';
    }
    // 6) แผนกที่ระบุชื่อ
    var named = [];
    depts.forEach(function (d) {
      if (d.kind === 'plan') return;
      var names = [d.name].concat(d.name.split('/')).map(function (x) { return x.trim().toLowerCase(); }).filter(function (x) { return x.length >= 2; });
      var best = 0; names.forEach(function (n) { if (ql.indexOf(n) >= 0) best = Math.max(best, n.length); });
      if (new RegExp('(^|[^a-z])' + d.code.toLowerCase() + '([^a-z]|$)').test(ql)) best = Math.max(best, 2);
      if (best) named.push([d, best]);
    });
    if (!admin && !named.length && has(/แผนกฉัน|แผนกผม|แผนกเรา|ของฉัน|ของผม/)) named.push([deptMap[user.dept], 9]);
    if (named.length && has(/วันนี้/) === false) {
      named.sort(function (a, b) { return b[1] - a[1]; });
      var d0 = named[0][0];
      if (!admin && d0.code !== user.dept) return 'คุณดูได้เฉพาะงานของแผนก ' + dn(user.dept);
      var g = { in_progress: [], ready: [], upcoming: [] };
      live.forEach(function (j) { (steps[j.jobId] || []).forEach(function (s) { if (s.dept === d0.code && !s.dupWait && g[s.stage]) g[s.stage].push(j); }); });
      Object.keys(g).forEach(function (k) { g[k].sort(byDue); });
      return '🏭 **แผนก' + d0.name + '**\n' +
        '🔵 กำลังผลิต ' + g.in_progress.length + ' งาน' + (g.in_progress.length ? '\n' + list(g.in_progress, 10) : '') + '\n\n' +
        '🟡 พร้อมผลิต ' + g.ready.length + ' งาน' + (g.ready.length ? '\n' + list(g.ready, 10) : '') + '\n\n' +
        '⏳ งานที่จะเข้ามา ' + g.upcoming.length + ' งาน' + (g.upcoming.length ? '\n' + list(g.upcoming, 6) : '');
    }
    // 7) ยอดผลิตวันนี้
    if (has(/วันนี้|ยอดผลิต|ผลิตได้|ยอดดี/)) {
      var by = {}, tt = t0.getTime();
      store.read('Logs').forEach(function (l) {
        if (l.action !== 'output' || new Date(l.at).getTime() < tt) return;
        if (!admin && l.dept !== user.dept) return;
        var o = by[l.dept] = by[l.dept] || { good: 0, waste: 0, n: 0 }; o.good += num(l.good); o.waste += num(l.waste); o.n++;
      });
      var ks = Object.keys(by);
      if (!ks.length) return 'วันนี้ยังไม่มีการบันทึกยอดผลิต';
      return '📊 **ยอดผลิตวันนี้**\n' + ks.sort(function (a, b) { return (deptMap[a] ? deptMap[a].order : 99) - (deptMap[b] ? deptMap[b].order : 99); }).map(function (k) {
        var o = by[k]; return '• ' + dn(k) + ': ดี **' + fmtNum(o.good) + '** ' + ((deptMap[k] && deptMap[k].unit) || '') + ' · เสีย ' + fmtNum(o.waste) + ' · บันทึก ' + o.n + ' ครั้ง';
      }).join('\n');
    }
    // 8) ภาพรวมงานค้างแต่ละแผนก
    if (has(/แผนก|ค้าง|คิว|ภาพรวม|สรุป|ทั้งหมด|สถานะ|กี่งาน|เท่าไร|เท่าไหร่/)) {
      var cnt = {};
      live.forEach(function (j) { (steps[j.jobId] || []).forEach(function (s) { if (s.dupWait) return; var c = cnt[s.dept] = cnt[s.dept] || { in_progress: 0, ready: 0, upcoming: 0 }; if (s.stage in c) c[s.stage]++; }); });
      var rows = depts.filter(function (d) { return d.active && d.kind !== 'plan' && cnt[d.code] && (admin || d.code === user.dept); }).map(function (d) {
        var c = cnt[d.code]; return '• **' + d.name + '**: กำลังผลิต ' + c.in_progress + ' · พร้อมผลิต ' + c.ready + ' · จะเข้ามา ' + c.upcoming;
      });
      var pln = admin ? jobs.filter(function (j) { return j.status === 'planning'; }).length : 0;
      return '📋 **งานในสายการผลิตตอนนี้ ' + live.length + ' งาน**' + (pln ? ' (+ รอลงแผน ' + pln + ' งาน)' : '') + '\n' + (rows.join('\n') || 'ไม่มีงานค้าง');
    }
    return 'ยังไม่เข้าใจคำถามนี้ — ตอนนี้ตอบด้วย **ผู้ช่วยในระบบ** (ยังไม่ได้ตั้งค่า AI) ถามได้เช่น\n' +
      '• พิมพ์เลขที่งาน ชื่องาน หรือชื่อลูกค้า เช่น "งาน ' + ((live[0] && live[0].jobNo) || 'A6902004') + ' อยู่ไหน"\n' +
      '• งานไหนใกล้ถึงกำหนดส่ง / เลยกำหนด\n• งานแยกตามหมวด / งานหลังพิมพ์มีอะไรบ้าง\n• แผนกพิมพ์มีงานอะไรบ้าง\n• แต่ละแผนกมีงานค้างเท่าไร\n• งานไหนยอดเสียเกิน\n• งานที่ต้องสั่งกระดาษ\n• ยอดผลิตวันนี้' + (admin ? '\n• งานที่ยังไม่ลงแผน' : '') +
      (admin ? '\n\nตั้งค่า Gemini API key (ฟรี) ที่เมนู "ตั้งค่า PDF / AI" เพื่อให้ AI ตอบได้ทุกคำถาม' : '');
  }

  api.aiChat = function (token, messages) {
    var user = auth(token);
    messages = (messages || []).filter(function (m) { return m && str(m.text); }).slice(-12);
    if (!messages.length || messages[messages.length - 1].role !== 'user') fail('กรุณาพิมพ์คำถาม');
    if (!aiConfig().key) return { text: localChat(user, messages[messages.length - 1].text), local: true };
    var deptMap = byKey(departments(), 'code');
    var today = new Date();
    var system = [
      'คุณคือผู้ช่วย AI ของระบบติดตามและวางแผนงานพิมพ์ในโรงพิมพ์ ตอบเป็นภาษาไทย กระชับ เข้าใจง่าย',
      'วันนี้คือ ' + today.toISOString().slice(0, 10) + ' (ค.ศ.) — เวลาแสดงวันที่ให้ใช้รูปแบบ วัน/เดือน/ปี พ.ศ.',
      'ผู้ถาม: ' + user.displayName + ' แผนก ' + ((deptMap[user.dept] && deptMap[user.dept].name) || user.dept) + (user.role === 'admin' ? ' (PPC/ผู้ดูแล เห็นทุกงาน)' : ' (เห็นเฉพาะงานที่เกี่ยวกับแผนกตัวเอง)'),
      'ตอบโดยอ้างอิงจากข้อมูลงานด้านล่างเท่านั้น ระบุเลขที่งานเสมอ ถ้าข้อมูลไม่มีให้บอกตรงๆ ว่าไม่พบ ห้ามแต่งข้อมูล',
      'คุณแก้ไขข้อมูลในระบบไม่ได้ ถ้าผู้ใช้ขอให้บันทึกหรือแก้ ให้แนะนำวิธีทำในหน้าเว็บ (เช่น ปุ่ม "บันทึกยอดผลิต", "ปิดงาน ส่งต่อ")',
      'ความหมายสถานะ: "รอขั้นก่อนหน้า" = งานที่จะเข้ามา, "พร้อมผลิต" = ขั้นก่อนหน้าเสร็จแล้ว ดึงเข้าผลิตได้ (ขั้นตอนหลังจัดซื้อ/สั่งกระดาษเริ่มได้เลย ไม่ต้องรอจัดซื้อเสร็จ)',
      '',
      '===== เครื่องจักรและกำลังคนแต่ละแผนก =====',
      factoryContext(),
      '',
      '===== ข้อมูลงานปัจจุบัน =====',
      chatContext(user) || '(ไม่มีงาน)'
    ].join('\n');
    var contents = messages.map(function (m) {
      return { role: m.role === 'model' ? 'model' : 'user', parts: [{ text: str(m.text).slice(0, 4000) }] };
    });
    return { text: gemini(null, { contents: contents, system: system, temperature: 0.3 }) };
  };

  // =====================================================================
  //  ฟีเจอร์จากระบบแผนผลิตเดิม (GLPH): วันหยุด · QC · งานซ่อม · แผนส่ง · จัดรถ · งานวันนี้/ขยับขั้น
  //  จัดคิวอัตโนมัติ · จำลองงาน · อีเมล · KPI · หยุดซ่อมเครื่อง · นัดส่งไฟล์ · คลังงานเก่า
  // =====================================================================
  function dayN(iso) { var p = str(iso).slice(0, 10).split('-'); return Math.round(Date.UTC(+p[0], p[1] - 1, +p[2]) / 864e5); }
  function isoN(n) { return new Date(n * 864e5).toISOString().slice(0, 10); }
  function wdN(n) { return ((n + 4) % 7 + 7) % 7; }
  function localYmd(d) { d = d instanceof Date ? d : new Date(d); if (isNaN(d)) return ''; return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function todayIso() { return localYmd(new Date()); }
  function hm(v) { var m = str(v).match(/^(\d{1,2}):(\d\d)/); return m && +m[1] < 24 && +m[2] < 60 ? ('0' + m[1]).slice(-2) + ':' + m[2] : ''; }
  function r2(v) { return Math.round(num(v) * 100) / 100; }
  function jobMap() { return byKey(store.read('Jobs').map(function (j) { return normJob(j); }), 'jobId'); }
  function jobBrief(j) {
    return j ? { jobId: j.jobId, jobNo: j.jobNo, jobName: j.jobName, customer: j.customer, dueDate: j.dueDate, qty: j.qty, unit: j.unit, status: j.status, priority: j.priority, storeLoc: j.storeLoc || '' } : null;
  }
  function deptNameOf(code) { var d = byKey(departments(), 'code')[code]; return d ? d.name : code; }
  /** ช่วงวันผลิตที่ใช้จริงของขั้นตอน (วันที่ PPC ใส่ หรือวันของรายการย่อยจากแผนผลิต) + ชม. */
  function stepRange(s) {
    var own = (s.items || []).filter(function (it) { return it.ps || it.pe; });
    var ds = own.map(function (it) { return it.ps || it.pe; }).concat(own.map(function (it) { return it.pe || it.ps; })).sort();
    var a = s.planStart || ds[0] || '', b = s.planEnd || (ds.length ? ds[ds.length - 1] : '') || a;
    if (b < a) b = a;
    var ih = (s.items || []).reduce(function (t, it) { return t + num(it.hrs); }, 0);
    return { a: a, b: a ? b : '', h: num(s.planHrs) || r2(ih) };
  }
  function canQc(u) { return u.role === 'admin' || u.dept === 'QC'; }
  function canDlv(u) { return u.role === 'admin' || u.dept === 'DLV'; }
  function canFd(u) { return u.role === 'admin' || u.dept === 'GRA'; }

  // ---------- ค่าตั้ง (จัดคิว / รถส่งของ / อีเมล / คลังงาน) ----------
  api.saveOptions = function (token, obj) {
    auth(token, { admin: true });
    Object.keys(obj || {}).forEach(function (k) {
      if (!(k in OPTION_DEFAULTS)) return;
      var v = str(obj[k]).slice(0, 500);
      if (/^mail(Ppc|Acc)(To|Cc)$/.test(k)) v = v.split(/[,;\s]+/).filter(function (x) { return /^[^@\s<>"'(),;:]+@[^@\s<>"'(),;:]+\.[a-z]{2,}$/i.test(x); }).slice(0, 10).join(',');
      else if (/Hour$/.test(k)) v = String(Math.max(0, Math.min(23, Math.round(num(v)))));
      else if (k === 'mailOn') v = /^(1|true|on)$/i.test(v) ? '1' : '';
      else if (k === 'trucks' || k === 'dlSlots' || k === 'dlPlaces') v = splitList(v).map(function (x) { return x.slice(0, 30); }).slice(0, 30).join(',');
      else v = String(Math.max(0, Math.min(9999, num(v))));
      setSetting(k, v);
    });
    return settings();
  };

  // ---------- 1) วันหยุดประจำปีของบริษัท ----------
  function holidayMap() { var m = {}; store.read('Holidays').forEach(function (h) { var d = ymd(h.date); if (d) m[d] = str(h.name) || 'วันหยุดบริษัท'; }); return m; }
  function isWorkN(n, hol) { return wdN(n) !== 0 && !hol[isoN(n)]; }
  api.holidays = function (token) {
    auth(token);
    return store.read('Holidays').map(function (h) { return { date: ymd(h.date), name: str(h.name) }; }).filter(function (h) { return h.date; })
      .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
  };
  api.saveHolidays = function (token, list) {
    auth(token, { admin: true });
    var seen = {}, rows = [];
    (list || []).forEach(function (h) { var d = ymd(h && h.date); if (!d || seen[d]) return; seen[d] = 1; rows.push({ date: d, name: str(h.name).slice(0, 80) }); });
    if (rows.length > 500) fail('ใส่วันหยุดได้ไม่เกิน 500 วัน');
    rows.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    replaceAll('Holidays', rows);
    return api.holidays(token);
  };

  // ---------- 14) หยุดซ่อมเครื่อง ----------
  /** ชม.หยุดต่อวัน { เครื่อง: { วันที่: ชม. } } · หยุดทั้งแผนก (ไม่ระบุเครื่อง) ใช้คีย์ '@รหัสแผนก' */
  function downtimeMap() {
    var m = {};
    store.read('Downtime').forEach(function (r) {
      var d = ymd(r.date), h = num(r.hrs); if (!d || h <= 0) return;
      var k = str(r.machine) || '@' + str(r.dept), o = m[k] = m[k] || {}; o[d] = r2((o[d] || 0) + h);
    });
    return m;
  }
  function normDt(r) {
    return { dtId: str(r.dtId), dept: str(r.dept), machine: str(r.machine), date: ymd(r.date), start: hm(r.start), end: hm(r.end), hrs: num(r.hrs),
      cause: str(r.cause), by: str(r.by), createdAt: str(r.createdAt) };
  }
  api.dtList = function (token, f) {
    var u = auth(token); f = f || {};
    var dept = u.role === 'admin' ? str(f.dept) : u.dept;
    return store.read('Downtime').map(normDt).filter(function (r) {
      return (!dept || r.dept === dept) && (!f.from || r.date >= f.from) && (!f.to || r.date <= f.to);
    }).sort(function (a, b) { return b.date.localeCompare(a.date) || b.start.localeCompare(a.start); });
  };
  api.dtSave = function (token, r) {
    var u = auth(token); r = r || {};
    var dept = str(r.dept) || u.dept;
    if (!canWorkDept(u, dept)) fail('บันทึกได้เฉพาะแผนกตัวเอง');
    if (!byKey(departments(), 'code')[dept]) fail('ไม่พบแผนก');
    var d = ymd(r.date); if (!d) fail('กรุณาใส่วันที่');
    var s = hm(r.start), e = hm(r.end), h = num(r.hrs);
    var mins = function (x) { return +x.slice(0, 2) * 60 + +x.slice(3); };
    if (!(h > 0) && s && e) h = (mins(e) - mins(s) + (mins(e) <= mins(s) ? 1440 : 0)) / 60;
    if (!(h > 0)) fail('กรุณาใส่จำนวนชั่วโมง หรือเวลาเริ่ม-เสร็จ');
    var data = { dept: dept, machine: str(r.machine).slice(0, 80), date: d, start: s, end: e, hrs: Math.min(24, r2(h)), cause: str(r.cause).slice(0, 300) };
    var id = str(r.dtId);
    if (id) {
      var cur = store.read('Downtime').filter(function (x) { return x.dtId === id; })[0];
      if (!cur) fail('ไม่พบรายการ');
      if (!canWorkDept(u, str(cur.dept))) fail('แก้ได้เฉพาะแผนกตัวเอง');
      store.update('Downtime', 'dtId', id, data);
    } else {
      id = store.uuid(); data.dtId = id; data.by = u.username; data.createdAt = nowIso();
      store.insert('Downtime', data);
    }
    return normDt(store.read('Downtime').filter(function (x) { return x.dtId === id; })[0]);
  };
  api.dtDelete = function (token, id) {
    var u = auth(token), cur = store.read('Downtime').filter(function (x) { return x.dtId === id; })[0];
    if (!cur) return true;
    if (!canWorkDept(u, str(cur.dept))) fail('ลบได้เฉพาะแผนกตัวเอง');
    store.remove('Downtime', 'dtId', id);
    return true;
  };

  // ---------- 2) รอบ QC ----------
  function normQc(r) {
    return { qcId: str(r.qcId), jobId: str(r.jobId), stepId: str(r.stepId), part: str(r.part), round: num(r.round) || 1, planDate: ymd(r.planDate),
      result: str(r.result), qty: num(r.qty), defect: num(r.defect), note: str(r.note), by: str(r.by), at: str(r.at), createdAt: str(r.createdAt) };
  }
  /** งานที่ QC / จัดส่ง เลือกได้: งานที่ลงแผนแล้ว (ยังไม่อยู่ในคลังงานเก่า) + ชิ้นส่วน + ขั้นตอน */
  api.pickJobs = function (token) {
    var u = auth(token);
    if (!canQc(u) && !canDlv(u)) fail('เฉพาะ PPC / QC / จัดส่ง');
    var steps = stepsByJob();
    return store.read('Jobs').map(function (j) { return normJob(j); }).filter(function (j) {
      return !j.archived && (j.status === 'active' || j.status === 'hold' || j.status === 'completed');
    }).map(function (j) {
      var b = jobBrief(j), parts = [];
      (steps[j.jobId] || []).forEach(function (s) { s.items.forEach(function (it) { if (it.part && parts.indexOf(it.part) < 0) parts.push(it.part); }); });
      b.parts = parts;
      b.steps = (steps[j.jobId] || []).map(function (s) { return { stepId: s.stepId, dept: s.dept, subtype: s.subtype, seq: s.seq, stage: s.stage }; });
      return b;
    }).sort(function (a, b) { return (a.dueDate || '9999').localeCompare(b.dueDate || '9999'); });
  };
  api.qcList = function (token, f) {
    var u = auth(token); if (!canQc(u)) fail('เฉพาะ PPC / QC');
    f = f || {};
    var jm = jobMap();
    return store.read('QcRounds').map(normQc).filter(function (r) {
      return (!f.jobId || r.jobId === f.jobId) && (!f.open || !r.result);
    }).map(function (r) { r.job = jobBrief(jm[r.jobId]); return r; })
      .sort(function (a, b) { return (a.result ? 1 : 0) - (b.result ? 1 : 0) || (a.planDate || '9999').localeCompare(b.planDate || '9999') || a.round - b.round; });
  };
  api.qcSave = function (token, r) {
    var u = auth(token); if (!canQc(u)) fail('เฉพาะ PPC / QC');
    r = r || {};
    var j = jobMap()[str(r.jobId)]; if (!j) fail('ไม่พบงาน');
    var part = str(r.part).slice(0, 120), id = str(r.qcId);
    var data = { jobId: j.jobId, stepId: str(r.stepId), part: part, planDate: ymd(r.planDate), note: str(r.note).slice(0, 500) };
    if (id) {
      if (!store.read('QcRounds').some(function (x) { return x.qcId === id; })) fail('ไม่พบรอบ QC');
      store.update('QcRounds', 'qcId', id, data);
    } else {
      var n = store.read('QcRounds').filter(function (x) { return x.jobId === j.jobId && str(x.part) === part; }).reduce(function (a, x) { return Math.max(a, num(x.round)); }, 0);
      id = store.uuid();
      data.qcId = id; data.round = n + 1; data.result = ''; data.qty = 0; data.defect = 0; data.by = u.username; data.at = ''; data.createdAt = nowIso();
      store.insert('QcRounds', data);
    }
    return normQc(store.read('QcRounds').filter(function (x) { return x.qcId === id; })[0]);
  };
  api.qcResult = function (token, qcId, res) {
    var u = auth(token); if (!canQc(u)) fail('เฉพาะ PPC / QC');
    res = res || {};
    var cur = store.read('QcRounds').filter(function (x) { return x.qcId === qcId; })[0];
    if (!cur) fail('ไม่พบรอบ QC');
    var result = str(res.result);
    if (['pass', 'fail', ''].indexOf(result) < 0) fail('ผลตรวจไม่ถูกต้อง');
    store.update('QcRounds', 'qcId', qcId, { result: result, qty: Math.max(0, num(res.qty)), defect: Math.max(0, num(res.defect)),
      note: res.note !== undefined ? str(res.note).slice(0, 500) : str(cur.note), by: u.username, at: result ? nowIso() : '' });
    return normQc(store.read('QcRounds').filter(function (x) { return x.qcId === qcId; })[0]);
  };
  api.qcDelete = function (token, qcId) {
    var u = auth(token); if (!canQc(u)) fail('เฉพาะ PPC / QC');
    store.remove('QcRounds', 'qcId', qcId);
    return true;
  };

  // ---------- 3) เอกสารแก้ไขงาน (Rework) ----------
  function normRw(r) {
    return { rwId: str(r.rwId), docNo: str(r.docNo), jobId: str(r.jobId), part: str(r.part), shortQty: num(r.shortQty), unit: str(r.unit), cause: str(r.cause),
      seq: num(r.seq), dept: str(r.dept), machine: str(r.machine), qty: num(r.qty), todo: str(r.todo), planDate: ymd(r.planDate), hrs: num(r.hrs),
      status: str(r.status) || 'open', by: str(r.by), createdAt: str(r.createdAt), doneBy: str(r.doneBy), doneAt: str(r.doneAt), qcId: str(r.qcId) };
  }
  api.rwList = function (token, f) {
    var u = auth(token); f = f || {};
    var dept = canQc(u) ? str(f.dept) : u.dept, jm = jobMap();
    return store.read('Rework').map(normRw).filter(function (r) {
      return (!dept || r.dept === dept) && (!f.jobId || r.jobId === f.jobId) && (!f.open || r.status !== 'done');
    }).map(function (r) { r.job = jobBrief(jm[r.jobId]); return r; })
      .sort(function (a, b) { return (a.status === 'done' ? 1 : 0) - (b.status === 'done' ? 1 : 0) || b.docNo.localeCompare(a.docNo) || a.seq - b.seq; });
  };
  api.rwSave = function (token, doc) {
    var u = auth(token); if (!canQc(u)) fail('เฉพาะ PPC / QC');
    doc = doc || {};
    var j = jobMap()[str(doc.jobId)]; if (!j) fail('ไม่พบงาน');
    var lines = (doc.lines || []).filter(function (l) { return l && str(l.dept); });
    if (!lines.length) fail('ต้องมีขั้นตอนที่ต้องแก้อย่างน้อย 1 ขั้น');
    var dm = byKey(departments(), 'code');
    lines.forEach(function (l) { if (!dm[str(l.dept)]) fail('ไม่พบแผนก ' + l.dept); });
    var docNo = str(doc.docNo), old = docNo ? store.read('Rework').filter(function (x) { return x.docNo === docNo; }) : [];
    if (docNo && !old.length) fail('ไม่พบเอกสาร ' + docNo);
    if (!docNo) {
      var ym = todayIso().slice(2, 7).replace('-', ''), pre = 'RW-' + ym + '-';
      var n = store.read('Rework').filter(function (x) { return str(x.docNo).indexOf(pre) === 0; }).reduce(function (a, x) { return Math.max(a, num(str(x.docNo).slice(pre.length))); }, 0);
      docNo = pre + ('00' + (n + 1)).slice(-3);
    }
    var oldBy = byKey(old, 'rwId'), keep = {};
    lines.forEach(function (l, i) {
      var row = { docNo: docNo, jobId: j.jobId, part: str(doc.part).slice(0, 120), shortQty: Math.max(0, num(doc.shortQty)), unit: str(doc.unit).slice(0, 20),
        cause: str(doc.cause).slice(0, 500), qcId: str(doc.qcId), seq: i + 1, dept: str(l.dept), machine: str(l.machine).slice(0, 80), qty: Math.max(0, num(l.qty)),
        todo: str(l.todo).slice(0, 300), planDate: ymd(l.planDate), hrs: Math.max(0, r2(l.hrs)) };
      if (l.rwId && oldBy[l.rwId]) { keep[l.rwId] = 1; store.update('Rework', 'rwId', l.rwId, row); }
      else { row.rwId = store.uuid(); row.status = 'open'; row.by = u.username; row.createdAt = nowIso(); row.doneBy = ''; row.doneAt = ''; store.insert('Rework', row); }
    });
    old.forEach(function (x) { if (!keep[x.rwId]) store.remove('Rework', 'rwId', x.rwId); });
    return api.rwList(token, { jobId: j.jobId }).filter(function (r) { return r.docNo === docNo; });
  };
  api.rwDone = function (token, rwId, done) {
    var u = auth(token), r = store.read('Rework').filter(function (x) { return x.rwId === rwId; })[0];
    if (!r) fail('ไม่พบงานซ่อม');
    if (!canWorkDept(u, str(r.dept)) && !canQc(u)) fail('งานซ่อมนี้ไม่ใช่ของแผนกคุณ');
    store.update('Rework', 'rwId', rwId, done ? { status: 'done', doneBy: u.username, doneAt: nowIso() } : { status: 'open', doneBy: '', doneAt: '' });
    return true;
  };
  api.rwDelete = function (token, docNo) {
    var u = auth(token); if (!canQc(u)) fail('เฉพาะ PPC / QC');
    store.remove('Rework', 'docNo', docNo);
    return true;
  };
  /** งานซ่อมที่ยังไม่เสร็จ → แถวในตรวจแผน / ใบงานรายวัน / ภาระงาน (งานด่วน) */
  function reworkRows(dept) {
    var jm = jobMap();
    return store.read('Rework').map(normRw).filter(function (r) { return r.status !== 'done' && (!dept || r.dept === dept); }).map(function (r) {
      var j = jm[r.jobId] || {};
      return { d: r.dept, m: r.machine, j: j.jobNo || '-', n: j.jobName || '', nm: 'งานซ่อม ' + r.docNo + (r.todo ? ': ' + r.todo : ''), h: r.hrs, t: r.qty, u: r.unit,
        g: 0, q: j.qty || 0, qu: j.unit || '', si: r.planDate, ei: r.planDate, due: j.dueDate || '', pv: '', pd: 1, pe: '', urg: 1, fb: '', st: '', run: 0,
        sid: 'rw:' + r.rwId, c: j.customer || '', pt: r.part, rw: 1, ca: '', cn: '' };
    });
  }

  // ---------- 4) แผนส่ง · แบ่งส่ง · งานฝาก  /  5) จัดรถ  (แบบหน้าต่าง "แผนส่ง-แบ่งส่ง-งานฝาก" ของระบบเดิม) ----------
  //  1 แถว = 1 รอบส่ง · จำนวนว่าง = "ที่เหลือ" · วันส่งว่าง = รอเรียก · fk = งานฝาก (รอเรียก) · ติ๊กส่งแล้ว = ส่งครบรอบนั้น
  function normDl(r) {
    return { dlId: str(r.dlId), jobId: str(r.jobId), round: num(r.round) || 1, planDate: ymd(r.planDate), planTime: hm(r.planTime), slot: str(r.slot), qty: num(r.qty), unit: str(r.unit),
      place: str(r.place), addr: str(r.addr), zone: str(r.zone), contact: str(r.contact), pallets: num(r.pallets), kg: num(r.kg), hrs: str(r.hrs) === '' ? 1 : num(r.hrs),
      truck: str(r.truck), tripSeq: num(r.tripSeq), fk: str(r.fk) === '1' ? 1 : 0, fkAt: str(r.fkAt),
      status: str(r.status) || 'plan', sentQty: num(r.sentQty), sentAt: str(r.sentAt), note: str(r.note), by: str(r.by), createdAt: str(r.createdAt) };
  }
  /** จำนวนที่ใช้ของแต่ละรอบ (use): กรอกจำนวน = ตามนั้น · ว่าง = ยอดผลิตที่เหลือจากรอบที่กรอก (รอบว่างแรกของงาน) · ส่งแล้ว = จำนวนที่ส่งจริง */
  function dlUse(jm, rows) {
    var by = {};
    rows.forEach(function (r) { (by[r.jobId] = by[r.jobId] || []).push(r); });
    Object.keys(by).forEach(function (id) {
      var L = by[id].sort(function (a, b) { return a.round - b.round; }), q = num((jm[id] || {}).qty), fix = 0, first = true;
      var ex = function (r) { return r.status === 'sent' && r.sentQty > 0 ? r.sentQty : r.qty > 0 ? r.qty : null; };
      L.forEach(function (r) { var e = ex(r); if (e !== null) fix += e; });
      L.forEach(function (r) {
        var e = ex(r);
        if (e !== null) r.use = e;
        else { r.use = first ? Math.max(0, q - fix) : 0; first = false; }
      });
    });
    return rows;
  }
  /** สรุปต่องาน: ยอดผลิต · ลงแผนส่งแล้ว · ส่งแล้ว · ยังไม่ลงแผน · คงเหลือฝาก · ผลิตเสร็จแล้วหรือยัง */
  function dlSummary(jm, steps, rows) {
    var by = {}, out = {};
    rows.forEach(function (r) { (by[r.jobId] = by[r.jobId] || []).push(r); });
    Object.keys(jm).forEach(function (id) {
      var j = jm[id], L = by[id] || [], st = steps[id] || [];
      var planned = L.reduce(function (a, r) { return a + num(r.use); }, 0);
      var sent = L.filter(function (r) { return r.status === 'sent'; }).reduce(function (a, r) { return a + num(r.use); }, 0);
      var dated = L.filter(function (r) { return r.status !== 'sent' && r.planDate; }).reduce(function (a, r) { return a + num(r.use); }, 0);
      var prod = st.filter(function (s) { return s.dept !== 'DLV'; }), dlv = st.filter(function (s) { return s.dept === 'DLV'; })[0];
      out[id] = { qty: j.qty, planned: planned, sent: sent, dated: dated, left: Math.max(0, j.qty - sent), unplanned: j.qty - planned, rounds: L.length,
        wait: L.some(function (r) { return r.status !== 'sent' && (r.fk || !r.planDate); }) ? 1 : 0,
        last: L.filter(function (r) { return r.status === 'sent'; }).reduce(function (a, r) { return r.planDate > a ? r.planDate : a; }, ''),
        made: prod.length > 0 && prod.every(function (s) { return s.stage === 'done' || s.stage === 'skipped'; }), dlvDone: !!(dlv && dlv.stage === 'done') };
    });
    return out;
  }
  function dlRead() { var jm = jobMap(); return { jm: jm, rows: dlUse(jm, store.read('Deliveries').map(normDl)) }; }
  /** ส่งครบยอดผลิต → ปิดขั้นจัดส่ง + จบงาน · ส่งบางส่วน = ขั้นจัดส่งกำลังทำ (ยอดดีตามที่ส่ง) */
  function dlSync(u, jobId) {
    var D = dlRead(), j = D.jm[jobId], closed = false;
    var sent = D.rows.filter(function (x) { return x.jobId === jobId && x.status === 'sent'; }).reduce(function (a, x) { return a + x.use; }, 0);
    var dlv = store.read('Steps').map(normStep).filter(function (s) { return s.jobId === jobId && s.dept === 'DLV'; })[0];
    if (dlv && j && j.status !== 'planning' && j.qty > 0 && sent >= j.qty && dlv.status !== 'done') {
      store.update('Steps', 'stepId', dlv.stepId, { status: 'done', goodQty: sent, startedAt: dlv.startedAt || nowIso(), finishedAt: nowIso(), updatedAt: nowIso() });
      addLog(u, dlv, 'done', 0, 0, 0, 'ส่งครบตามแผนส่ง');
      refreshJobStatus(jobId); closed = true;
    } else if (dlv && dlv.status !== 'done' && dlv.status !== 'skipped' && sent > 0 && num(dlv.goodQty) !== sent) {
      store.update('Steps', 'stepId', dlv.stepId, { goodQty: sent, status: dlv.status === 'pending' ? 'in_progress' : dlv.status, startedAt: dlv.startedAt || nowIso(), updatedAt: nowIso() });
    }
    return { sent: sent, qty: j ? j.qty : 0, closed: closed };
  }
  function dlOpts() {
    var st = settings();
    return { slot: splitList(st.dlSlots), place: splitList(st.dlPlaces), car: splitList(st.trucks), capP: num(st.truckPallets), capK: num(st.truckKg), capH: num(st.truckHrs) || 8 };
  }
  /** ข้อมูลหน้าต่างแผนส่ง: รอบส่งทุกรอบ + งานที่เกี่ยวข้อง (ไม่รวมยกเลิก/คลังเก่า · งานที่ส่งครบแล้วแสดงเฉพาะที่มีรอบส่ง) */
  api.dlData = function (token) {
    var u = auth(token); if (!canDlv(u)) fail('เฉพาะ PPC / จัดส่ง');
    var D = dlRead(), steps = stepsByJob(), sum = dlSummary(D.jm, steps, D.rows), has = {}, jobs = {};
    D.rows.forEach(function (r) { has[r.jobId] = 1; });
    Object.keys(D.jm).forEach(function (id) {
      var j = D.jm[id], s = sum[id];
      if (!has[id] && (j.archived || j.status === 'cancelled' || j.status === 'completed' || s.dlvDone)) return;
      jobs[id] = { jobId: id, jobNo: j.jobNo, jobName: j.jobName, customer: j.customer, qty: j.qty, unit: j.unit, dueDate: j.dueDate, status: j.status,
        storeLoc: j.storeLoc || '', made: s.made ? 1 : 0, dlvDone: s.dlvDone ? 1 : 0, archived: j.archived ? 1 : 0 };
    });
    return { t: nowIso(), today: todayIso(), rows: D.rows.filter(function (r) { return jobs[r.jobId]; }), jobs: jobs, opts: dlOpts() };
  };
  function dlFields(f, j, isNew) {
    var d = {};
    if (f.qty !== undefined) { var q = str(f.qty) === '' ? 0 : num(String(f.qty).replace(/,/g, '')); if (q < 0 || !isFinite(q)) fail('จำนวนส่ง "' + f.qty + '" ต้องมากกว่า 0 (หรือว่าง = ที่เหลือ)'); d.qty = q || ''; }
    if (f.date !== undefined) { if (str(f.date) && !ymd(f.date)) fail('วันส่ง "' + f.date + '" ไม่ใช่วันที่'); d.planDate = ymd(f.date); }
    if (f.time !== undefined) d.planTime = hm(f.time);
    [['slot', 60], ['place', 200], ['addr', 300], ['zone', 60], ['contact', 200], ['truck', 40], ['note', 500]].forEach(function (x) {
      if (f[x[0]] !== undefined && (!isNew || str(f[x[0]]) !== '')) d[x[0]] = str(f[x[0]]).slice(0, x[1]);
    });
    ['pallets', 'kg'].forEach(function (k) { if (f[k] !== undefined) d[k] = Math.max(0, num(f[k])) || ''; });
    if (f.hrs !== undefined) d.hrs = str(f.hrs) === '' ? '' : Math.max(0, Math.min(24, num(f.hrs)));
    if (isNew) d.unit = str(f.unit || j.unit).slice(0, 20);
    return d;
  }
  /** บันทึกหลายรายการในครั้งเดียว: [{t:'upd', dlId, f:{…}, fk} | {t:'add', jobId, f:{…}, fk}] · f.sent = ติ๊กส่งแล้ว */
  api.dlSaveBatch = function (token, ops) {
    var u = auth(token); if (!canDlv(u)) fail('เฉพาะ PPC / จัดส่ง');
    var jm = jobMap(), all = store.read('Deliveries').map(normDl), byId = byKey(all, 'dlId'), touched = {}, out = { upd: 0, add: 0, sent: 0 }, stamp = nowIso();
    (ops || []).slice(0, 300).forEach(function (op) {
      op = op || {}; var f = op.f || {};
      if (op.t === 'upd') {
        var r = byId[str(op.dlId)]; if (!r) fail('ไม่พบรอบส่ง (มีคนลบไปแล้ว) — กดโหลดใหม่');
        var d = dlFields(f, jm[r.jobId] || {}, false);
        if (op.fk !== undefined) { d.fk = op.fk ? '1' : ''; d.fkAt = op.fk ? stamp + ' ' + u.username : ''; }
        if (f.sent !== undefined) {
          if (f.sent && r.status !== 'sent') { d.status = 'sent'; d.sentAt = nowIso(); d.sentQty = ''; out.sent++; }
          else if (!f.sent && r.status === 'sent') { d.status = 'plan'; d.sentAt = ''; d.sentQty = ''; }
        }
        store.update('Deliveries', 'dlId', r.dlId, d); out.upd++; touched[r.jobId] = 1;
      } else if (op.t === 'add') {
        var j = jm[str(op.jobId)]; if (!j) fail('ไม่พบงาน');
        var n = store.read('Deliveries').filter(function (x) { return x.jobId === j.jobId; }).reduce(function (a, x) { return Math.max(a, num(x.round)); }, 0);
        var a = dlFields(f, j, true);
        a.dlId = store.uuid(); a.jobId = j.jobId; a.round = n + 1; a.status = 'plan'; a.sentQty = ''; a.sentAt = ''; a.tripSeq = ''; a.by = u.username; a.createdAt = nowIso();
        a.fk = op.fk ? '1' : ''; a.fkAt = op.fk ? stamp + ' ' + u.username : '';
        if (a.fk) a.planDate = '';
        store.insert('Deliveries', a); out.add++; touched[j.jobId] = 1;
      }
    });
    // ติ๊กส่งแล้ว → เก็บจำนวนที่ส่งจริง (= จำนวนที่ใช้ของรอบ ณ ตอนส่ง) แล้วอัปเดตขั้นจัดส่ง
    var D = dlRead();
    D.rows.forEach(function (r) { if (touched[r.jobId] && r.status === 'sent' && !r.sentQty) store.update('Deliveries', 'dlId', r.dlId, { sentQty: r.use }); });
    out.closed = Object.keys(touched).filter(function (id) { return dlSync(u, id).closed; }).length;
    var res = api.dlData(token); res.res = out; return res;
  };
  api.dlList = function (token, f) {
    var u = auth(token); if (!canDlv(u)) fail('เฉพาะ PPC / จัดส่ง');
    f = f || {};
    var D = dlRead(), jm = D.jm, sum = dlSummary(jm, stepsByJob(), D.rows);
    var rows = D.rows.filter(function (r) {
      return (!f.jobId || r.jobId === f.jobId) && (!f.from || (r.planDate && r.planDate >= f.from)) && (!f.to || (r.planDate && r.planDate <= f.to)) && (!f.open || r.status === 'plan');
    }).map(function (r) { r.job = jobBrief(jm[r.jobId]); r.sum = sum[r.jobId] || null; return r; })
      .sort(function (a, b) {
        return (a.planDate || '9999').localeCompare(b.planDate || '9999') || a.truck.localeCompare(b.truck) || a.tripSeq - b.tripSeq || (a.planTime || '99').localeCompare(b.planTime || '99') || a.round - b.round;
      });
    var consign = [];
    if (!f.jobId) Object.keys(jm).forEach(function (id) {
      var j = jm[id], s = sum[id];
      if (j.archived || j.status === 'cancelled' || j.status === 'planning' || !s.made || s.dlvDone) return;
      if (j.qty > 0 && s.left <= 0) return;
      var b = jobBrief(j); b.sum = s; consign.push(b);
    });
    consign.sort(function (a, b) { return (a.dueDate || '9999').localeCompare(b.dueDate || '9999'); });
    return { rows: rows, consign: consign, sum: f.jobId ? sum[f.jobId] || null : null, trucks: splitList(settings().trucks) };
  };
  /** เพิ่ม/แก้รอบเดียว (ใช้ในหน้ารายละเอียดงาน) */
  api.dlSave = function (token, r) {
    var u = auth(token); if (!canDlv(u)) fail('เฉพาะ PPC / จัดส่ง');
    r = r || {};
    var j = jobMap()[str(r.jobId)]; if (!j) fail('ไม่พบงาน');
    var f = { qty: r.qty, date: r.planDate, time: r.planTime, slot: r.slot, place: r.place, addr: r.addr, zone: r.zone, contact: r.contact, pallets: r.pallets, kg: r.kg, hrs: r.hrs, truck: r.truck, note: r.note };
    var id = str(r.dlId);
    if (id) {
      if (!store.read('Deliveries').some(function (x) { return x.dlId === id; })) fail('ไม่พบรอบส่ง');
      var d = dlFields(f, j, false); if (r.unit !== undefined) d.unit = str(r.unit).slice(0, 20);
      if (r.fk !== undefined) { d.fk = r.fk ? '1' : ''; if (r.fk) d.planDate = ''; }
      store.update('Deliveries', 'dlId', id, d);
    } else {
      var res = api.dlSaveBatch(token, [{ t: 'add', jobId: j.jobId, f: f, fk: r.fk ? 1 : 0 }]);
      id = res.rows.filter(function (x) { return x.jobId === j.jobId; }).reduce(function (a, x) { return x.round > a.round ? x : a; }, { round: 0 }).dlId;
    }
    if (r.storeLoc !== undefined) store.update('Jobs', 'jobId', j.jobId, { storeLoc: str(r.storeLoc).slice(0, 300) });
    return dlRead().rows.filter(function (x) { return x.dlId === id; })[0];
  };
  /** ส่งแล้ว (sentQty = จำนวนที่ส่งจริง · null = ยกเลิกการส่ง) — ส่งครบยอดสั่ง → ปิดขั้นจัดส่งของงานให้ */
  api.dlSent = function (token, dlId, sentQty) {
    var u = auth(token); if (!canDlv(u)) fail('เฉพาะ PPC / จัดส่ง');
    var r = dlRead().rows.filter(function (x) { return x.dlId === dlId; })[0];
    if (!r) fail('ไม่พบรอบส่ง');
    if (sentQty === null || sentQty === false) store.update('Deliveries', 'dlId', dlId, { status: 'plan', sentQty: '', sentAt: '' });
    else store.update('Deliveries', 'dlId', dlId, { status: 'sent', sentQty: num(sentQty) > 0 ? num(sentQty) : r.use, sentAt: nowIso() });
    return dlSync(u, r.jobId);
  };
  api.dlDelete = function (token, dlId) {
    var u = auth(token); if (!canDlv(u)) fail('เฉพาะ PPC / จัดส่ง');
    var r = store.read('Deliveries').filter(function (x) { return x.dlId === dlId; })[0];
    store.remove('Deliveries', 'dlId', dlId);
    if (r) dlSync(u, str(r.jobId));
    return true;
  };
  /** ตำแหน่งเก็บ (งานฝาก) ของงาน — บรรทัดแรก = ที่เก็บ · ล็อตที่ฝาก เขียนแบบ "01/12/26 = 500" */
  api.setStoreLoc = function (token, jobId, loc) {
    var u = auth(token); if (!canDlv(u)) fail('เฉพาะ PPC / จัดส่ง');
    if (!jobMap()[jobId]) fail('ไม่พบงาน');
    store.update('Jobs', 'jobId', jobId, { storeLoc: str(loc).slice(0, 300) });
    return true;
  };
  /** จัดรถอัตโนมัติของวันนั้น (รอบที่ยังไม่เลือกคัน): โซนเดียวกัน = คันเดียวกัน · เรียงตามช่วงเวลา · ไม่เกินพาเลท/น้ำหนัก/ชม.ขนของต่อคัน */
  api.dlAutoTruck = function (token, date) {
    var u = auth(token); if (!canDlv(u)) fail('เฉพาะ PPC / จัดส่ง');
    date = ymd(date); if (!date) fail('กรุณาเลือกวันที่');
    var o = dlOpts(), names = o.car, capP = o.capP || 1e9, capK = o.capK || 1e9, capH = o.capH || 1e9;
    var all = dlRead().rows.filter(function (r) { return r.planDate === date && r.status === 'plan'; }), L = all.filter(function (r) { return !r.truck || r.tripSeq; });
    var kept = {}; all.forEach(function (r) { if (r.truck && !r.tripSeq) { var t = kept[r.truck] = kept[r.truck] || { p: 0, k: 0, h: 0 }; t.p += r.pallets; t.k += r.kg; t.h += r.hrs; } });
    L.sort(function (a, b) { return (a.planTime || a.slot || '99').localeCompare(b.planTime || b.slot || '99'); });
    var zones = {}, order = [], loads = [], used = {};
    L.forEach(function (r) { var z = r.zone || r.place || '-'; if (!zones[z]) { zones[z] = []; order.push(z); } zones[z].push(r); });
    function nextName() { for (var i = 0; i < names.length; i++) if (!used[names[i]]) return names[i]; return 'คัน ' + (loads.length + 1); }
    order.forEach(function (z) {
      zones[z].forEach(function (r) {
        var t = loads.filter(function (x) { return x.zone === z && x.p + r.pallets <= capP && x.k + r.kg <= capK && x.h + r.hrs <= capH; })[0];
        if (!t) { var nm = nextName(), k0 = kept[nm] || { p: 0, k: 0, h: 0 }; used[nm] = 1; t = { name: nm, zone: z, p: k0.p, k: k0.k, h: k0.h, list: [] }; loads.push(t); }
        t.p += r.pallets; t.k += r.kg; t.h += r.hrs; t.list.push(r);
      });
    });
    loads.forEach(function (t) { t.list.forEach(function (r, i) { store.update('Deliveries', 'dlId', r.dlId, { truck: t.name, tripSeq: i + 1 }); }); });
    return loads.map(function (t) { return { truck: t.name, zone: t.zone, pallets: t.p, kg: t.k, hrs: t.h, n: t.list.length, over: t.p > capP || t.k > capK || t.h > capH }; });
  };

  // ---------- 6) งานวันนี้ (ติ๊กหลายรายการ) ----------
  api.bulkComplete = function (token, ids) {
    var user = auth(token), ok = 0, errors = [];
    (ids || []).slice(0, 300).forEach(function (id) {
      id = str(id);
      try {
        if (id.indexOf('rw:') === 0) { api.rwDone(token, id.slice(3), true); ok++; return; }
        var r = store.read('Steps').filter(function (s) { return s.stepId === id; })[0];
        if (!r || str(r.status) === 'done' || str(r.status) === 'skipped') return;
        if (!canWorkDept(user, str(r.dept))) fail('ไม่ใช่ขั้นตอนของแผนกคุณ');
        api.completeStep(token, id); ok++;
      } catch (e) { errors.push(String(e && e.message || e)); }
    });
    return { ok: ok, errors: errors };
  };

  // ---------- 10) จัดคิวอัตโนมัติ  /  11) จำลองงาน ----------
  /**
   * คิดวันผลิตของขั้นตอนตามกำลังเครื่องต่อวัน (ชม./วัน จากเครื่องจักร − หยุดซ่อม) ข้ามวันอาทิตย์และวันหยุดบริษัท
   *  - เรียงงาน: ด่วนก่อน → กำหนดส่งก่อน → ลงแผนก่อน · ขั้นถัดไปเริ่มหลังขั้นก่อนหน้าเสร็จ (+วันรอแห้งหลังพิมพ์)
   *  - จัดซื้อไม่บล็อกขั้นถัดไป (ยกเว้นแผนกที่รอกระดาษ) · ส่งจ้างนอก = จำนวนวันคงที่ · จัดส่ง = หลังขั้นสุดท้าย
   *  - ขั้นที่มีวันอยู่แล้วและไม่ได้จัดใหม่ = จองกำลังเครื่องไว้ก่อน
   *  o.mode: 'empty' = เฉพาะขั้นที่ยังไม่มีวัน · 'auto' = + ขั้นที่ระบบเคยจัด · 'all' = เริ่มแผนใหม่ทุกขั้นที่ยังไม่เสร็จ
   */
  function schedule(o) {
    o = o || {};
    var st = settings(), hol = holidayMap(), dtm = downtimeMap(), today = dayN(o.from || todayIso());
    var dayHrs = num(st.schedDayHrs) || 8, defHrs = num(st.schedDefHrs) || 4, dry = Math.round(num(st.schedDryDays)), paperDays = Math.max(1, Math.round(num(st.schedPaperDays)) || 1), supDays = Math.max(1, Math.round(num(st.schedSupDays)) || 1);
    var mlist = machines().filter(function (m) { return m.active !== false; }), mm = byKey(mlist, 'machine'), dm = byKey(departments(), 'code');
    var dcap = {}, ddt = {};
    mlist.forEach(function (m) { dcap[m.dept] = (dcap[m.dept] || 0) + num(m.hrsPerDay); });
    Object.keys(dtm).forEach(function (k) {
      var dp = k.charAt(0) === '@' ? k.slice(1) : mm[k] && mm[k].dept; if (!dp) return;
      var o2 = ddt[dp] = ddt[dp] || {}; Object.keys(dtm[k]).forEach(function (d) { o2[d] = (o2[d] || 0) + dtm[k][d]; });
    });
    var used = {};
    function cap(key, n) {
      if (!isWorkN(n, hol)) return 0;
      var iso = isoN(n), id = key.slice(2), c;
      if (key.charAt(0) === 'm') c = (num(mm[id] && mm[id].hrsPerDay) || dayHrs) - num((dtm[id] || {})[iso]);
      else c = (dcap[id] || dayHrs) - num((ddt[id] || {})[iso]);
      return Math.max(0, c);
    }
    function free(key, n) { return cap(key, n) - ((used[key] || {})[n] || 0); }
    function use(key, n, h) { var u = used[key] = used[key] || {}; u[n] = (u[n] || 0) + h; }
    function resOf(s) { var m = mm[s.subtype]; return m && m.dept === s.dept && num(m.hrsPerDay) > 0 ? 'm:' + s.subtype : 'd:' + s.dept; }
    function take(s, n, h) { var k = resOf(s); use(k, n, h); if (k.charAt(0) === 'm') use('d:' + s.dept, n, h); }
    function room(s, n) { var k = resOf(s), f = free(k, n); return k.charAt(0) === 'm' ? Math.min(f, free('d:' + s.dept, n)) : f; }
    function nextWork(n) { for (var g = 0; g < 400 && !isWorkN(n, hol); g++) n++; return n; }
    function workDays(a, k) { a = nextWork(a); for (var i = 1; i < k; i++) a = nextWork(a + 1); return a; } // วันทำงานที่ k นับจาก a (a = วันที่ 1)
    function hoursOf(s) {
      var r = stepRange(s); if (r.h > 0) return { h: r.h };
      var m = mm[s.subtype], q = num(s.targetQty), rate = num(m && m.rate), setup = num(m && m.setupHrs), meth = str(m && m.method);
      if (m && /คงที่/.test(meth)) return { days: Math.max(1, Math.round(num(m.minDays)) || 1) };
      if (m && rate > 0 && q > 0) {
        if (/หน่วย\/ชม/.test(meth)) return { h: q / rate + setup };
        if (/นาที\/หน่วย/.test(meth)) return { h: q * rate / 60 + setup };
        if (/หน่วย\/วัน/.test(meth)) return { h: q / rate * (num(m.hrsPerDay) || dayHrs) + setup };
      }
      return { h: defHrs, est: true };
    }
    var nw = noWaitDepts(), steps = stepsByJob();
    var jobs = store.read('Jobs').map(function (j) { return normJob(j); }).filter(function (j) {
      return !j.archived && (j.status === 'active' || (j.status === 'planning' && (o.planning || (o.jobIds && o.jobIds.indexOf(j.jobId) >= 0))));
    });
    if (o.extra) { jobs.push(o.extra.job); steps[o.extra.job.jobId] = annotate(o.extra.steps, nw); }
    function willPlan(s, j) {
      if (s.stage === 'done' || s.stage === 'skipped') return false;
      if (j.sim) return true;
      if (o.jobIds && o.jobIds.indexOf(j.jobId) < 0) return false;
      var r = stepRange(s);
      if (o.mode === 'all') return true;
      if (o.mode === 'auto') return !r.a || s.planAuto === '1';
      return !r.a;
    }
    function remFrac(s) { return s.stage === 'in_progress' && s.targetQty > 0 ? Math.max(0.1, 1 - s.goodQty / s.targetQty) : 1; }
    // 1) ขั้นที่มีวันอยู่แล้ว (ไม่จัดใหม่) จองกำลังเครื่องก่อน · เลยวันแล้วยังไม่เสร็จ = ยอดที่เหลือมาลงวันนี้
    jobs.forEach(function (j) {
      (steps[j.jobId] || []).forEach(function (s) {
        if (s.stage === 'done' || s.stage === 'skipped' || willPlan(s, j)) return;
        var r = stepRange(s); if (!r.a || !(r.h > 0)) return;
        var a = Math.max(dayN(r.a), today), b = Math.max(dayN(r.b), today), days = [];
        for (var d = a; d <= b; d++) if (isWorkN(d, hol)) days.push(d);
        if (!days.length) days.push(nextWork(a));
        var h = r.h * (dayN(r.b) < today ? remFrac(s) : 1);
        days.forEach(function (d) { take(s, d, h / days.length); });
      });
    });
    // 2) จัดคิวทีละงาน
    jobs.sort(function (a, b) {
      // งานจำลอง: ต่อท้ายคิว (ไม่กระทบงานจริง) · แทรกคิว (rush) = ได้กำลังเครื่องก่อนทุกงาน — เหมือนตัวจัดคิวของระบบเดิม
      if (!!a.sim !== !!b.sim) return (a.sim ? 1 : -1) * (o.extra && o.extra.rush ? -1 : 1);
      return num(b.priority) - num(a.priority) || (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || str(a.plannedAt || a.createdAt).localeCompare(str(b.plannedAt || b.createdAt));
    });
    var out = [];
    jobs.forEach(function (j) {
      var all = (steps[j.jobId] || []).slice().sort(function (a, b) { return a.seq - b.seq; }), endOf = {};
      var jr = { jobId: j.jobId, jobNo: j.jobNo, jobName: j.jobName, customer: j.customer, dueDate: j.dueDate, priority: j.priority, status: j.status, steps: [], finish: '', late: false, sim: !!j.sim, changed: 0 };
      all.forEach(function (s) {
        var r = stepRange(s);
        if (!willPlan(s, j)) {
          if (s.stage === 'done' || s.stage === 'skipped') { endOf[s.stepId] = -1e9; return; }
          endOf[s.stepId] = r.a ? dayN(r.b) : today - 1;
          jr.steps.push({ stepId: s.stepId, dept: s.dept, subtype: s.subtype, seq: s.seq, ps: r.a, pe: r.b, h: r2(r.h), fixed: 1 });
          return;
        }
        var wp = nw.__wp && nw.__wp[s.dept], depEnd = today - 1, prEnd = -1e9;
        all.forEach(function (p) {
          if (p.seq >= s.seq || endOf[p.stepId] === undefined || (nw[p.dept] && !wp)) return;
          if (j.sim && p.part !== s.part) return; // งานจำลอง: แต่ละชิ้นส่วนเดินคู่ขนาน
          var e = endOf[p.stepId]; if (e > depEnd) depEnd = e;
          if (dm[p.dept] && dm[p.dept].kind === 'print' && e > prEnd) prEnd = e;
        });
        var start = nextWork(Math.max(today, depEnd + 1));
        if (prEnd > -1e9 && dry > 0) start = Math.max(start, nextWork(workDays(prEnd + 1, dry) + 1));
        if (j.sim && j.start) start = Math.max(start, nextWork(dayN(j.start)));
        if (j.sim && s.fix) start = nextWork(Math.max(today, dayN(s.fix))); // วันที่ทำที่กรอกเอง
        var kind = dm[s.dept] ? dm[s.dept].kind : '', hr = hoursOf(s), a = start, b = start, h = 0;
        if (j.sim && hr.est) hr = { days: 1, est: true }; // ไม่มีชม. (ไม่มีจำนวน/ค่ามาตรฐาน) → สมมุติ 1 วัน
        if (kind === 'purchase') { a = nextWork(today); b = workDays(a, paperDays); }
        else if (s.dept === 'DLV') { a = b = start; }
        else if (s.dept === 'SUP') { b = workDays(a, supDays); }
        else if (hr.days) { b = workDays(a, hr.days); }
        else {
          h = Math.max(0.25, hr.h * remFrac(s));
          var left = h, d = start, first = null;
          for (var g = 0; g < 600 && left > 0.001; g++, d++) {
            var f = room(s, d);
            if (f > 0.01) { var t = Math.min(f, left); take(s, d, t); left -= t; if (first === null) first = d; b = d; }
          }
          a = first === null ? start : first;
        }
        var ex = j.sim ? Math.max(0, Math.min(30, Math.round(num(s.ex)))) : 0, x0 = '';
        if (ex > 0) { x0 = isoN(b); b = workDays(b + 1, ex); } // เผื่อเวลา +N วันทำงาน → ขั้นถัดไปรอจนจบ
        endOf[s.stepId] = b;
        var ps = isoN(a), pe = isoN(b);
        if (ps !== r.a || pe !== (r.b || r.a)) jr.changed++;
        var o2 = { stepId: s.stepId, dept: s.dept, subtype: s.subtype, seq: s.seq, ps: ps, pe: pe, h: r2(h), est: hr.est ? 1 : 0, plan: 1, was: r.a ? r.a + (r.b && r.b !== r.a ? '~' + r.b : '') : '' };
        if (j.sim) { o2.part = s.part; o2.ex = ex; o2.x0 = x0; o2.fix = s.fix || ''; o2.days = hr.days || 0; }
        jr.steps.push(o2);
      });
      jr.steps.forEach(function (x) { if (x.pe && x.pe > jr.finish) jr.finish = x.pe; });
      jr.late = !!(j.dueDate && jr.finish && jr.finish > j.dueDate);
      out.push(jr);
    });
    return { from: isoN(today), jobs: out };
  }
  api.autoPlan = function (token, o) {
    var u = auth(token, { admin: true }); o = o || {};
    var mode = ['empty', 'auto', 'all'].indexOf(o.mode) >= 0 ? o.mode : 'empty';
    var ids = Array.isArray(o.jobIds) && o.jobIds.length ? o.jobIds.map(str) : null;
    var r = schedule({ mode: mode, planning: !!o.planning, jobIds: ids });
    r.mode = mode;
    if (!o.apply) return r;
    var at = nowIso(), batch = store.uuid(), n = 0, smap = byKey(store.read('Steps').map(normStep), 'stepId'), rel = [];
    r.jobs.forEach(function (j) {
      if (j.status === 'planning' && o.release) rel.push(j.jobId);
      j.steps.forEach(function (x) {
        var s = x.plan && smap[x.stepId]; if (!s) return;
        store.insert('PlanHist', { histId: batch, at: at, by: u.username, stepId: s.stepId,
          data: JSON.stringify({ planStart: s.planStart, planEnd: s.planEnd, planHrs: s.planHrs || '', planAuto: s.planAuto, items: s.items.map(function (it) { return [it.ps || '', it.pe || '']; }) }) });
        s.items.forEach(function (it) { if (it.ps || it.pe) { it.ps = x.ps; it.pe = x.pe; } });
        store.update('Steps', 'stepId', s.stepId, { planStart: x.ps, planEnd: x.pe === x.ps ? '' : x.pe, planHrs: x.h || '', planAuto: '1',
          items: s.items.length ? JSON.stringify(s.items) : '', updatedAt: nowIso() });
        n++;
      });
    });
    // เก็บประวัติไว้ 5 รอบล่าสุด
    var seen = {}, batches = [];
    store.read('PlanHist').forEach(function (h) { if (!seen[h.histId]) { seen[h.histId] = 1; batches.push({ id: h.histId, at: str(h.at) }); } });
    batches.sort(function (a, b) { return b.at.localeCompare(a.at); }).slice(5).forEach(function (b) { store.remove('PlanHist', 'histId', b.id); });
    if (rel.length) r.released = api.releaseJobs(token, rel).released;
    r.applied = n;
    return r;
  };
  api.autoPlanUndo = function (token) {
    auth(token, { admin: true });
    var H = store.read('PlanHist');
    if (!H.length) fail('ไม่มีแผนเดิมให้คืน');
    var last = H.reduce(function (a, h) { return str(h.at) > a.at ? { at: str(h.at), id: h.histId } : a; }, { at: '', id: '' });
    var rows = H.filter(function (h) { return h.histId === last.id; }), smap = byKey(store.read('Steps').map(normStep), 'stepId'), n = 0;
    rows.forEach(function (h) {
      var d, s = smap[h.stepId]; if (!s) return;
      try { d = JSON.parse(h.data); } catch (e) { return; }
      s.items.forEach(function (it, i) { var p = d.items && d.items[i]; if (!p) return; if (p[0]) it.ps = p[0]; else delete it.ps; if (p[1]) it.pe = p[1]; else delete it.pe; });
      store.update('Steps', 'stepId', s.stepId, { planStart: d.planStart || '', planEnd: d.planEnd || '', planHrs: d.planHrs || '', planAuto: d.planAuto || '',
        items: s.items.length ? JSON.stringify(s.items) : '', updatedAt: nowIso() });
      n++;
    });
    store.remove('PlanHist', 'histId', last.id);
    return { restored: n, at: last.at };
  };
  api.autoPlanInfo = function (token) {
    auth(token, { admin: true });
    var at = store.read('PlanHist').reduce(function (a, h) { return str(h.at) > a ? str(h.at) : a; }, '');
    return { lastAt: at };
  };
  /**
   * 🧪 จำลองงาน (แบบหน้าต่างจำลองของระบบเดิม) — ไม่บันทึกอะไรลงแผนจริง
   *  o = { name, cust, qty, start, due, ship, sales, rush, parts:[{ part, steps:[{ dept, subtype, targetQty, unit, planHrs, date, ex }] }] }
   *  - ชม.ของขั้น = ชม.ที่กรอก หรือคิดจากค่ามาตรฐานเครื่อง (เหมือนแผนจริง) · ไม่มีทั้งคู่ = สมมุติ 1 วัน
   *  - ใส่งานจำลองต่อท้ายคิวงานจริงทั้งแผน แล้วให้ตัวจัดคิวคิดตามกำลังเครื่อง · แต่ละชิ้นส่วนเดินคู่ขนาน
   *  - ⚡ แทรกคิว = งานจำลองได้กำลังเครื่องก่อนทุกงาน → เทียบวันของงานจริงที่โดนเลื่อน
   *  - ⏳ เผื่อเวลา +N วันทำงานต่อขั้น · วันที่ทำ = ล็อกวันเริ่มของขั้นนั้น
   */
  function simInput(o) {
    o = o || {};
    var dm = byKey(departments(), 'code'), seq = 0, steps = [], parts = [];
    (o.parts || []).slice(0, 10).forEach(function (p, pi) {
      var L = ((p && p.steps) || []).filter(function (s) { return s && dm[str(s.dept)] && str(s.dept) !== 'DLV'; }).slice(0, 40);
      if (!L.length) return;
      parts.push({ part: str(p.part).slice(0, 60) || 'ชิ้นส่วน ' + (pi + 1), idx: pi });
      L.forEach(function (s) {
        seq++;
        var x = normStep({ stepId: '__sim' + seq, jobId: '__sim', seq: seq, dept: str(s.dept), subtype: str(s.subtype), targetQty: num(s.targetQty), planHrs: num(s.planHrs), unit: str(s.unit), status: 'pending' });
        x.part = pi; x.ex = Math.max(0, Math.min(30, Math.round(num(s.ex)))); x.fix = ymd(s.date);
        steps.push(x);
      });
    });
    if (!steps.length) fail('ยังไม่มีขั้นตอน — เพิ่มขั้นในชิ้นส่วนก่อน');
    var job = { jobId: '__sim', jobNo: 'จำลอง', jobName: str(o.name) || 'งานจำลอง', customer: str(o.cust), dueDate: ymd(o.due), qty: num(o.qty),
      priority: '', status: 'active', sim: true, start: ymd(o.start), plannedAt: '9999' };
    return { job: job, steps: steps, parts: parts };
  }
  function simCalc(o) {
    var I = simInput(o), rush = !!(o && o.rush);
    var run = function (r) { return schedule({ mode: 'auto', extra: { job: JSON.parse(JSON.stringify(I.job)), steps: I.steps.map(function (s) { var c = JSON.parse(JSON.stringify(s)); return c; }), rush: r } }); };
    var M1 = run(rush), M0 = rush ? run(false) : null, hol = holidayMap();
    var sim = M1.jobs.filter(function (x) { return x.sim; })[0], fin = sim ? sim.finish : '';
    var parts = I.parts.map(function (p) {
      var st = sim.steps.filter(function (x) { return x.part === p.idx; }).map(function (x) {
        return { dept: x.dept, subtype: x.subtype, ps: x.ps, pe: x.pe, h: x.h, est: x.est, ex: x.ex, x0: x.x0, fix: x.fix, days: x.days };
      });
      return { part: p.part, steps: st, hrs: r2(st.reduce(function (t, x) { return t + num(x.h); }, 0)), est: st.filter(function (x) { return x.est; }).length };
    });
    var due = ymd(o.due), ship = ymd(o.ship);
    if (!ship && fin) { var n = dayN(fin) + 1; for (var g = 0; g < 60 && !isWorkN(n, hol); g++) n++; ship = isoN(n); }
    var res = { from: M1.from, start: ymd(o.start) && ymd(o.start) > M1.from ? ymd(o.start) : M1.from, finish: fin, due: due, ship: ship,
      ok: due && fin ? fin <= due : null, late: due && fin ? dayN(fin) - dayN(due) : 0, rush: rush ? 1 : 0, parts: parts,
      nEst: parts.reduce(function (t, p) { return t + p.est; }, 0), lateOthers: M1.jobs.filter(function (x) { return !x.sim && x.late; }).length };
    if (M0) {
      var base = {}, out = [], jobs = [], tot = 0;
      M0.jobs.forEach(function (j) { if (!j.sim) base[j.jobId] = j; });
      M1.jobs.forEach(function (j) {
        var b = base[j.jobId]; if (j.sim || !b) return;
        var bs = byKey(b.steps, 'stepId'), n = 0;
        j.steps.forEach(function (s) {
          var q = bs[s.stepId]; if (!q || (q.ps === s.ps && q.pe === s.pe)) return;
          n++; tot++;
          if (out.length < 80) out.push({ jobNo: j.jobNo, jobName: j.jobName, dept: s.dept, subtype: s.subtype, s0: q.ps, e0: q.pe, s1: s.ps, e1: s.pe });
        });
        if (n) jobs.push({ jobNo: j.jobNo, jobName: j.jobName, due: j.dueDate, f0: b.finish, f1: j.finish, n: n, newLate: !!(j.late && !b.late) });
      });
      res.impact = { steps: out, jobs: jobs, n: tot, more: tot > out.length ? 1 : 0, newLate: jobs.filter(function (x) { return x.newLate; }).length };
    }
    return res;
  }
  api.simulateJob = function (token, o) {
    auth(token, { admin: true });
    return simCalc(o || {});
  };
  /** 📥 ลงแผนจริง: สร้างงาน "รอลงแผน" ตามขั้นตอนในหน้าจำลอง + วันผลิตตามผลจำลอง (ระบบจัดให้ → จัดคิวอัตโนมัติขยับได้) */
  api.simCommit = function (token, o, jobNo) {
    auth(token, { admin: true });
    o = o || {}; jobNo = str(jobNo).slice(0, 60);
    if (!jobNo) fail('ใส่เลขที่งานจริงก่อนลงแผน');
    var r = simCalc(o), I = simInput(o), steps = [];
    I.steps.forEach(function (s) {
      var p = I.parts.filter(function (x) { return x.idx === s.part; })[0], q = r.parts.filter(function (x) { return x.part === p.part; })[0];
      var k = I.steps.filter(function (x) { return x.part === s.part; }).indexOf(s), d = q && q.steps[k];
      steps.push({ seq: steps.length + 1, dept: s.dept, subtype: s.subtype, detail: I.parts.length > 1 ? p.part : '', targetQty: s.targetQty, unit: s.unit,
        planStart: d ? d.ps : '', planEnd: d ? d.pe : '', planHrs: s.planHrs || (d && !d.est ? d.h : ''), planAuto: d && d.ps ? '1' : '' });
    });
    var j = api.saveJob(token, { jobNo: jobNo, jobName: I.job.jobName, customer: I.job.customer, qty: I.job.qty, dueDate: I.job.dueDate, note: 'จากหน้าจำลองงาน' }, steps, { draft: true });
    return { jobId: j.jobId, jobNo: jobNo, steps: steps.length, finish: r.finish };
  };
  /** 💾 ผลจำลองที่บันทึก (ทุกคนในทีม PPC เห็น · เก็บ 200 รายการล่าสุด) */
  function simInfo(o, res) { return JSON.stringify({ cust: str(o.cust).slice(0, 80), qty: num(o.qty), finish: str(res && res.finish), due: str(o.due), ok: res ? res.ok : null, parts: (o.parts || []).length }); }
  api.simList = function (token) {
    auth(token, { admin: true });
    return store.read('SimSaved').map(function (r) {
      var i = {}; try { i = JSON.parse(str(r.info) || '{}'); } catch (e) {}
      return { simId: str(r.simId), name: str(r.name), by: str(r.by), at: str(r.at), info: i };
    }).sort(function (a, b) { return b.at.localeCompare(a.at); });
  };
  api.simSave = function (token, name, o, res) {
    var u = auth(token, { admin: true });
    name = str(name).slice(0, 100) || str(o && o.name) || 'งานจำลอง';
    var data = JSON.stringify({ o: o || {}, res: res || null });
    if (data.length > 45000) data = JSON.stringify({ o: o || {}, res: null });
    if (data.length > 45000) fail('ข้อมูลจำลองยาวเกินไป — ลดจำนวนชิ้นส่วน/ขั้นตอน');
    var id = store.uuid();
    store.insert('SimSaved', { simId: id, name: name, data: data, info: simInfo(o || {}, res), by: u.username, at: nowIso() });
    var L = store.read('SimSaved').sort(function (a, b) { return str(b.at).localeCompare(str(a.at)); });
    L.slice(200).forEach(function (r) { store.remove('SimSaved', 'simId', r.simId); });
    return { simId: id, name: name };
  };
  api.simGet = function (token, id) {
    auth(token, { admin: true });
    var r = store.read('SimSaved').filter(function (x) { return x.simId === id; })[0];
    if (!r) fail('ไม่พบผลจำลองนี้ (อาจถูกลบแล้ว)');
    var d = {}; try { d = JSON.parse(str(r.data) || '{}'); } catch (e) {}
    return { simId: id, name: str(r.name), by: str(r.by), at: str(r.at), o: d.o || {}, res: d.res || null };
  };
  api.simDelete = function (token, id) {
    auth(token, { admin: true });
    store.remove('SimSaved', 'simId', str(id));
    return true;
  };

  // ---------- 15) นัดส่งไฟล์งาน / อุปกรณ์จากลูกค้า ----------
  var FD_TYPES = ['ไฟล์งาน', 'อุปกรณ์/แม่พิมพ์', 'ตัวอย่าง/ปรู๊ฟ', 'กระดาษ/วัสดุ', 'อื่นๆ'], FD_STAT = ['รอเข้า', 'เลื่อน', 'เข้าแล้ว', 'ยกเลิก'];
  function normFd(r) {
    return { fdId: str(r.fdId), date: ymd(r.date), customer: str(r.customer), sales: str(r.sales), jobNo: str(r.jobNo), jobName: str(r.jobName), item: str(r.item),
      type: str(r.type) || FD_TYPES[0], contact: str(r.contact), note: str(r.note), status: FD_STAT.indexOf(str(r.status)) >= 0 ? str(r.status) : 'รอเข้า',
      arrivedAt: ymd(r.arrivedAt), by: str(r.by), createdAt: str(r.createdAt) };
  }
  api.fdList = function (token, f) {
    var u = auth(token); if (!canFd(u)) fail('เฉพาะ PPC / กราฟฟิก');
    f = f || {};
    var old = isoN(dayN(todayIso()) - 180);
    return store.read('FileDue').map(normFd).filter(function (r) {
      var open = r.status === 'รอเข้า' || r.status === 'เลื่อน';
      if (f.open && !open) return false;
      if (!open && r.date < old) return false;
      return (!f.from || r.date >= f.from) && (!f.to || r.date <= f.to);
    }).sort(function (a, b) { return a.date.localeCompare(b.date); });
  };
  api.fdSave = function (token, r) {
    var u = auth(token); if (!canFd(u)) fail('เฉพาะ PPC / กราฟฟิก');
    r = r || {};
    var d = ymd(r.date); if (!d) fail('กรุณาใส่วันนัด');
    if (!str(r.customer) && !str(r.sales)) fail('ใส่ลูกค้า หรือ เซลล์ อย่างน้อย 1 ช่อง');
    var status = FD_STAT.indexOf(str(r.status)) >= 0 ? str(r.status) : 'รอเข้า';
    var data = { date: d, customer: str(r.customer).slice(0, 120), sales: str(r.sales).slice(0, 80), jobNo: str(r.jobNo).slice(0, 40), jobName: str(r.jobName).slice(0, 200),
      item: str(r.item).slice(0, 200), type: FD_TYPES.indexOf(str(r.type)) >= 0 ? str(r.type) : 'อื่นๆ', contact: str(r.contact).slice(0, 120), note: str(r.note).slice(0, 500),
      status: status, arrivedAt: status === 'เข้าแล้ว' ? ymd(r.arrivedAt) || todayIso() : '' };
    var id = str(r.fdId);
    if (id) {
      if (!store.read('FileDue').some(function (x) { return x.fdId === id; })) fail('ไม่พบนัดนี้');
      store.update('FileDue', 'fdId', id, data);
    } else { id = store.uuid(); data.fdId = id; data.by = u.username; data.createdAt = nowIso(); store.insert('FileDue', data); }
    return normFd(store.read('FileDue').filter(function (x) { return x.fdId === id; })[0]);
  };
  api.fdStatus = function (token, id, status) {
    var u = auth(token); if (!canFd(u)) fail('เฉพาะ PPC / กราฟฟิก');
    if (FD_STAT.indexOf(str(status)) < 0) fail('สถานะไม่ถูกต้อง');
    if (!store.read('FileDue').some(function (x) { return x.fdId === id; })) fail('ไม่พบนัดนี้');
    store.update('FileDue', 'fdId', id, { status: str(status), arrivedAt: str(status) === 'เข้าแล้ว' ? todayIso() : '' });
    return true;
  };
  api.fdDelete = function (token, id) {
    var u = auth(token); if (!canFd(u)) fail('เฉพาะ PPC / กราฟฟิก');
    store.remove('FileDue', 'fdId', id);
    return true;
  };

  // ---------- 13) KPI รายเดือน ----------
  api.kpi = function (token, ym) {
    auth(token, { admin: true });
    ym = /^\d{4}-\d\d$/.test(str(ym)) ? str(ym) : todayIso().slice(0, 7);
    var dm = departments(), jm = jobMap(), steps = stepsByJob(), per = {}, trend = {};
    dm.forEach(function (d) { per[d.code] = { code: d.code, name: d.name, color: d.color, good: 0, waste: 0, logs: 0, stepsDone: 0, dtHrs: 0, rework: 0 }; });
    store.read('Logs').forEach(function (l) {
      var k = localYmd(str(l.at)).slice(0, 7); if (!k) return;
      if (l.action === 'output') { var t = trend[k] = trend[k] || { good: 0, waste: 0 }; t.good += num(l.good); t.waste += num(l.waste); }
      if (k !== ym) return;
      var p = per[str(l.dept)]; if (!p) return;
      if (l.action === 'output') { p.good += num(l.good); p.waste += num(l.waste); p.logs++; }
      else if (l.action === 'done') p.stepsDone++;
    });
    store.read('Downtime').forEach(function (r) { var p = per[str(r.dept)]; if (p && ymd(r.date).slice(0, 7) === ym) p.dtHrs = r2(p.dtHrs + num(r.hrs)); });
    store.read('Rework').forEach(function (r) { var p = per[str(r.dept)]; if (p && localYmd(str(r.createdAt)).slice(0, 7) === ym) p.rework++; });
    var done = [], onTime = 0, newJobs = 0;
    Object.keys(jm).forEach(function (id) {
      var j = jm[id];
      if (localYmd(j.createdAt).slice(0, 7) === ym) newJobs++;
      if (j.status !== 'completed') return;
      var fin = (steps[id] || []).reduce(function (a, s) { return s.finishedAt > a ? s.finishedAt : a; }, '') || j.updatedAt, fl = localYmd(fin);
      if (fl.slice(0, 7) !== ym) return;
      var ok = !j.dueDate || fl <= j.dueDate; if (ok) onTime++;
      done.push({ jobId: j.jobId, jobNo: j.jobNo, jobName: j.jobName, customer: j.customer, dueDate: j.dueDate, finish: fl, ok: ok });
    });
    var qc = { pass: 0, fail: 0 };
    store.read('QcRounds').forEach(function (r) { if (r.result && localYmd(str(r.at)).slice(0, 7) === ym) qc[r.result === 'pass' ? 'pass' : 'fail']++; });
    return {
      ym: ym, newJobs: newJobs, qc: qc,
      depts: dm.map(function (d) { return per[d.code]; }).filter(function (p) { return p.good || p.waste || p.logs || p.stepsDone || p.dtHrs || p.rework; }),
      jobs: { done: done.length, onTime: onTime, list: done.sort(function (a, b) { return a.finish.localeCompare(b.finish); }) },
      trend: Object.keys(trend).sort().slice(-12).map(function (k) { return { ym: k, good: trend[k].good, waste: trend[k].waste }; })
    };
  };

  // ---------- 17) คลังงานเก่า (archive) ----------
  api.archiveJobs = function (token, days) {
    auth(token, { admin: true });
    days = Math.max(0, num(days === undefined || days === null || days === '' ? settings().archiveDays : days));
    var cut = Date.now() - days * 864e5, steps = stepsByJob(), n = 0;
    store.read('Jobs').forEach(function (j) {
      if (str(j.archived) === '1' || (j.status !== 'completed' && j.status !== 'cancelled')) return;
      var last = (steps[j.jobId] || []).reduce(function (a, s) { return s.finishedAt > a ? s.finishedAt : a; }, str(j.updatedAt));
      var t = new Date(last).getTime(); if (t && t > cut) return;
      store.update('Jobs', 'jobId', j.jobId, { archived: '1' }); n++;
    });
    return n;
  };
  api.unarchiveJob = function (token, jobId) {
    auth(token, { admin: true });
    if (!jobMap()[jobId]) fail('ไม่พบงาน');
    store.update('Jobs', 'jobId', jobId, { archived: '' });
    return true;
  };

  // ---------- 12) อีเมลอัตโนมัติ ----------
  function mailBuild(kind) {
    var T = todayIso(), t = dayN(T), jm = jobMap(), steps = stepsByJob(), secs = [], csv = '';
    var jobs = Object.keys(jm).map(function (k) { return jm[k]; }).filter(function (j) { return !j.archived; });
    var h = function (v) { return str(v).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
    var dd = function (iso) { iso = str(iso); return iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + (+iso.slice(0, 4) + 543) + (iso.length > 10 ? ' ' + iso.slice(11, 16) : '') : '-'; };
    var JS = { planning: 'รอลงแผน', active: 'กำลังผลิต', completed: 'ผลิตเสร็จ', hold: 'พักงาน', cancelled: 'ยกเลิก' };
    var sec = function (title, head, rows, color) { if (rows.length) secs.push({ title: title, head: head, rows: rows, color: color || '#1e40af' }); };
    var open = jobs.filter(function (j) { return j.status === 'active' || j.status === 'hold' || j.status === 'planning'; });
    var byDue = function (a, b) { return (a.dueDate || '9999').localeCompare(b.dueDate || '9999'); };
    var started = function (id) { return (steps[id] || []).some(function (s) { return s.stage === 'in_progress' || s.stage === 'done'; }); };
    var subject;
    if (kind === 'acc') {
      subject = 'ติดตามงานราย job ประจำวัน ' + dd(T);
      var groups = [
        ['ล่าช้า (เลยกำหนดส่ง)', '#dc2626', open.filter(function (j) { return j.dueDate && j.dueDate < T; })],
        ['กำลังผลิต', '#2563eb', open.filter(function (j) { return !(j.dueDate && j.dueDate < T) && j.status === 'active' && started(j.jobId); })],
        ['รอเริ่ม', '#64748b', open.filter(function (j) { return !(j.dueDate && j.dueDate < T) && !(j.status === 'active' && started(j.jobId)); })],
        ['ผลิตเสร็จแล้ว (15 วันล่าสุด)', '#16a34a', jobs.filter(function (j) { return j.status === 'completed' && dayN(localYmd(j.updatedAt) || T) >= t - 15; })]
      ];
      var lines = [['กลุ่ม', 'เลขที่งาน', 'ชื่องาน', 'ลูกค้า', 'จำนวน', 'หน่วย', 'กำหนดส่ง', 'สถานะ']];
      groups.forEach(function (g) {
        var L = g[2].sort(byDue);
        sec(g[0] + ' · ' + L.length + ' งาน', ['เลขที่งาน', 'ชื่องาน', 'ลูกค้า', 'จำนวน', 'กำหนดส่ง', 'สถานะ'], L.map(function (j) {
          lines.push([g[0], j.jobNo, j.jobName, j.customer, j.qty, j.unit, j.dueDate, JS[j.status] || j.status]);
          return [j.jobNo, j.jobName, j.customer, (j.qty || '') + ' ' + j.unit, dd(j.dueDate), JS[j.status] || j.status];
        }), g[1]);
      });
      var dl = store.read('Deliveries').map(normDl), sum = dlSummary(jm, steps, dl), cons = jobs.filter(function (j) { var s = sum[j.jobId]; return s && s.made && !s.dlvDone && j.status !== 'cancelled' && j.status !== 'planning' && (!j.qty || s.left > 0); });
      sec('งานฝาก (ผลิตเสร็จ ยังส่งไม่ครบ) · ' + cons.length + ' งาน', ['เลขที่งาน', 'ชื่องาน', 'ลูกค้า', 'ส่งแล้ว / สั่ง', 'คงเหลือ', 'ที่เก็บ'], cons.map(function (j) {
        var s = sum[j.jobId]; lines.push(['งานฝาก', j.jobNo, j.jobName, j.customer, s.left, j.unit, j.dueDate, 'ส่งแล้ว ' + s.sent]);
        return [j.jobNo, j.jobName, j.customer, s.sent + ' / ' + j.qty, s.left + ' ' + j.unit, j.storeLoc || '-'];
      }), '#a16207');
      csv = '﻿' + lines.map(function (r) { return r.map(function (c) { c = str(c); return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(','); }).join('\r\n');
    } else {
      subject = 'สรุปแจ้งเตือนประจำวัน PPC ' + dd(T);
      sec('งานเลยกำหนดส่ง', ['เลขที่งาน', 'ชื่องาน', 'ลูกค้า', 'กำหนดส่ง', 'สถานะ'], open.filter(function (j) { return j.dueDate && j.dueDate < T; }).sort(byDue)
        .map(function (j) { return [j.jobNo, j.jobName, j.customer, dd(j.dueDate) + ' (เลย ' + (t - dayN(j.dueDate)) + ' วัน)', JS[j.status]]; }), '#dc2626');
      sec('ใกล้กำหนดส่ง (ภายใน 3 วัน)', ['เลขที่งาน', 'ชื่องาน', 'ลูกค้า', 'กำหนดส่ง', 'สถานะ'], open.filter(function (j) { return j.dueDate && j.dueDate >= T && dayN(j.dueDate) - t <= 3; }).sort(byDue)
        .map(function (j) { return [j.jobNo, j.jobName, j.customer, dd(j.dueDate), JS[j.status]]; }), '#ea580c');
      var stuck = [], color = [];
      Object.keys(steps).forEach(function (id) {
        var j = jm[id]; if (!j || j.status !== 'active') return;
        steps[id].forEach(function (s) {
          if (s.stage === 'done' || s.stage === 'skipped') return;
          var r = stepRange(s);
          if (r.b && r.b < T) stuck.push([j.jobNo, j.jobName, deptNameOf(s.dept) + (s.subtype ? ' · ' + s.subtype : ''), dd(r.b)]);
          if (s.colorAppt && dayN(s.colorAppt) - t >= 0 && dayN(s.colorAppt) - t <= 1) color.push([j.jobNo, j.jobName, j.customer, dd(s.colorAppt), s.colorNote]);
        });
      });
      sec('ขั้นตอนค้าง (เลยวันผลิตตามแผน)', ['เลขที่งาน', 'ชื่องาน', 'ขั้นตอน', 'แผนเสร็จ'], stuck, '#b91c1c');
      sec('นัดลูกค้าดูสี วันนี้ / พรุ่งนี้', ['เลขที่งาน', 'ชื่องาน', 'ลูกค้า', 'นัด', 'หมายเหตุ'], color, '#7c3aed');
      sec('นัดส่งไฟล์งาน / อุปกรณ์ (ภายใน 7 วัน และเลยนัด)', ['วันนัด', 'ลูกค้า / เซลล์', 'งาน', 'สิ่งที่จะเข้า', 'สถานะ'], store.read('FileDue').map(normFd)
        .filter(function (f) { return (f.status === 'รอเข้า' || f.status === 'เลื่อน') && f.date && dayN(f.date) - t <= 7; }).sort(function (a, b) { return a.date.localeCompare(b.date); })
        .map(function (f) { var d = dayN(f.date) - t; return [dd(f.date) + (d < 0 ? ' (เลย ' + -d + ' วัน)' : d === 0 ? ' (วันนี้)' : ' (อีก ' + d + ' วัน)'), [f.customer, f.sales].filter(Boolean).join(' / '), [f.jobNo, f.jobName].filter(Boolean).join(' '), f.item + ' (' + f.type + ')', f.status]; }), '#0e7490');
      sec('รอบ QC ที่ถึงกำหนดตรวจ', ['เลขที่งาน', 'ชื่องาน', 'ชิ้นส่วน', 'รอบ', 'วันตรวจ'], store.read('QcRounds').map(normQc).filter(function (r) { return !r.result && r.planDate && r.planDate <= T; })
        .map(function (r) { var j = jm[r.jobId] || {}; return [j.jobNo, j.jobName, r.part || '-', r.round, dd(r.planDate)]; }), '#0f766e');
      sec('งานซ่อม (Rework) ที่ยังไม่เสร็จ', ['เอกสาร', 'เลขที่งาน', 'แผนก', 'สิ่งที่ต้องทำ', 'วันที่ทำ'], store.read('Rework').map(normRw).filter(function (r) { return r.status !== 'done'; })
        .map(function (r) { var j = jm[r.jobId] || {}; return [r.docNo, j.jobNo, deptNameOf(r.dept) + (r.machine ? ' · ' + r.machine : ''), r.todo, dd(r.planDate)]; }), '#9333ea');
      sec('รอบส่งของวันนี้', ['เวลา', 'เลขที่งาน', 'ลูกค้า', 'จำนวน', 'ที่ส่ง', 'รถ'], store.read('Deliveries').map(normDl).filter(function (r) { return r.status === 'plan' && r.planDate === T; })
        .map(function (r) { var j = jm[r.jobId] || {}; return [r.planTime || '-', j.jobNo, j.customer, r.qty + ' ' + r.unit, r.place, r.truck]; }), '#0369a1');
    }
    var body = secs.map(function (s) {
      return '<h3 style="margin:18px 0 6px;color:' + s.color + ';font-size:16px">' + h(s.title) + '</h3><table cellpadding="6" cellspacing="0" style="border-collapse:collapse;font-size:13px;width:100%">' +
        '<tr>' + s.head.map(function (x) { return '<th style="background:#f1f5f9;border:1px solid #cbd5e1;text-align:left">' + h(x) + '</th>'; }).join('') + '</tr>' +
        s.rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td style="border:1px solid #e2e8f0">' + h(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</table>';
    }).join('');
    var html = '<div style="font-family:Tahoma,Sarabun,sans-serif;color:#0f172a;max-width:900px"><h2 style="margin:0 0 4px">' + h(subject) + '</h2>' +
      (body || '<p>วันนี้ไม่มีรายการแจ้งเตือน</p>') + '<p style="color:#94a3b8;font-size:11px;margin-top:18px">ส่งอัตโนมัติจากระบบติดตามงานพิมพ์</p></div>';
    return { subject: subject, html: html, csv: csv, csvName: csv ? 'ติดตามงาน-' + T + '.csv' : '', any: secs.length > 0 };
  }
  function mailSend(kind) {
    var st = settings(), to = kind === 'acc' ? st.mailAccTo : st.mailPpcTo, cc = kind === 'acc' ? st.mailAccCc : '';
    if (!to) fail('ยังไม่ได้ใส่อีเมลผู้รับ (' + (kind === 'acc' ? 'ฝ่ายบัญชี' : 'PPC') + ')');
    if (typeof store.sendMail !== 'function') fail('ระบบนี้ส่งอีเมลไม่ได้ (โหมดทดลอง) — ใช้ได้บน Google Apps Script หรือเซิร์ฟเวอร์ในโรงงานที่เชื่อม Google Sheets แล้ว');
    var m = mailBuild(kind);
    store.sendMail(to, cc, m.subject, m.html, m.csv ? { name: m.csvName, text: m.csv } : null);
    setSetting('mailLast_' + kind, todayIso());
    return { to: to, subject: m.subject };
  }
  api.mailPreview = function (token, kind) { auth(token, { admin: true }); return mailBuild(kind === 'acc' ? 'acc' : 'ppc'); };
  api.mailSendNow = function (token, kind) { auth(token, { admin: true }); return mailSend(kind === 'acc' ? 'acc' : 'ppc'); };
  /** เรียกจากตัวตั้งเวลา (Apps Script ทุกชั่วโมง / เซิร์ฟเวอร์ทุก 5 นาที) — ส่งวันละครั้งเมื่อถึงเวลาที่ตั้ง (ไม่ส่งวันอาทิตย์/วันหยุด) */
  api._mailTick = function () {
    var st = settings(), T = todayIso(), hr = new Date().getHours(), out = [];
    if (st.mailOn !== '1' || wdN(dayN(T)) === 0 || holidayMap()[T]) return out;
    ['ppc', 'acc'].forEach(function (k) {
      var to = k === 'acc' ? st.mailAccTo : st.mailPpcTo, at = num(k === 'acc' ? st.mailAccHour : st.mailPpcHour);
      if (!to || hr < at || st['mailLast_' + k] === T) return;
      try { mailSend(k); out.push(k + ': ok'); } catch (e) { setSetting('mailLast_' + k, T); out.push(k + ': ' + (e && e.message)); }
    });
    return out;
  };

  // ----- ข้อมูลจำลองสำหรับทดสอบ -----
  api.seedDemo = function (token) {
    auth(token, { admin: true });
    var created = [];
    departments().forEach(function (d) {
      if (d.code === 'PPC') return;
      var username = d.code.toLowerCase();
      if (store.read('Users').some(function (u) { return u.username === username; })) return;
      var salt = store.uuid();
      store.insert('Users', { username: username, passHash: hashPw('1234', salt), salt: salt, displayName: 'พนักงาน' + d.name,
        dept: d.code, role: 'user', status: 'approved', createdAt: nowIso(), approvedBy: 'demo' });
      created.push(username);
    });
    // พนักงานตัวอย่าง (ชื่อสมมติ) ตามกำลังคนของแผนก — เฉพาะเมื่อยังไม่มีรายชื่อพนักงาน
    if (!store.read('Staff').length) {
      var demoStaff = [];
      departments().forEach(function (d) {
        for (var k = 1; k <= Math.min(num(d.headcount), 30); k++) {
          demoStaff.push({ empId: 'DEMO-' + d.code + '-' + k, name: 'พนักงานตัวอย่าง ' + d.name + ' ' + k, dept: d.code, group: '', division: d.division,
            shift: d.kind === 'print' && k % 2 === 0 ? 'ดึก' : 'เช้า', active: 'TRUE', updatedAt: nowIso() });
        }
      });
      replaceAll('Staff', demoStaff);
    }
    var salt2 = store.uuid();
    if (!store.read('Users').some(function (u) { return u.username === 'newstaff'; })) {
      store.insert('Users', { username: 'newstaff', passHash: hashPw('1234', salt2), salt: salt2, displayName: 'พนักงานใหม่ (รออนุมัติ)',
        dept: 'PRN', role: 'user', status: 'pending', createdAt: nowIso(), approvedBy: '' });
    }
    function d(offset) { var t = new Date(Date.now() + offset * 864e5); return t.toISOString().slice(0, 10); }
    var samples = [
      { job: { jobNo: 'DEMO-6912-001', jobName: 'หนังสือเรียนคณิตศาสตร์ ป.4', customer: 'สำนักพิมพ์ตัวอย่าง', openDate: d(-3), dueDate: d(7), qty: 3000, unit: 'เล่ม', size: 'A4', pages: '160', paper: 'ปอนด์ 70 แกรม / ปก อาร์ตการ์ด 260 แกรม', colors: '4/4', priority: '1' },
        steps: [
          { seq: 1, dept: 'PUR', subtype: 'สั่งกระดาษ', detail: 'กระดาษปอนด์ 70g 31x43" / อาร์ตการ์ด 260g 25x36"', paperType: 'ปอนด์ 70 แกรม', paperBrand: 'Double A', paperSize: '31x43', reams: 120, targetQty: 120, unit: 'รีม', _status: 'done' },
          { seq: 2, dept: 'GRA', detail: 'จัดหน้า 160 หน้า + ปก', _status: 'done' },
          { seq: 3, dept: 'ODM', detail: 'ปรู๊ฟดิจิตอลให้ลูกค้าเซ็น', targetQty: 2, _status: 'in_progress' },
          { seq: 3, dept: 'PLT', detail: 'เพลทเนื้อใน + ปก', unit: 'กรอบ', _status: 'ready', items: [
            { name: 'ปก (4/0)', target: 1, unit: 'กรอบ', info: '4 แผ่น/กรอบ · พิมพ์หน้าเดียว' },
            { name: 'เนื้อใน ยก 1-5 (1/1)', target: 5, unit: 'กรอบ', info: '2 แผ่น/กรอบ · กลับนอก' },
            { name: 'เนื้อใน ยก 6-10 (1/1)', target: 5, unit: 'กรอบ', info: '2 แผ่น/กรอบ · กลับนอก' }] },
          { seq: 4, dept: 'PRN', subtype: 'พิมพ์ ZP1', detail: 'ปก 4/0 + เนื้อใน 1/1 สี', items: [
            { name: 'ยก 1 · ปก', sheets: 1500, after: 100, target: 1600, allow: 150, unit: 'แผ่น', info: '4/0 · อาร์ตการ์ด 260g · 25×36' },
            { name: 'ยก 2 · เนื้อใน 1-16', sheets: 3000, after: 100, target: 3100, allow: 150, unit: 'แผ่น', info: '1/1 · ปอนด์ 70g · 31×43' },
            { name: 'ยก 3 · เนื้อใน 17-32', sheets: 3000, after: 100, target: 3100, allow: 150, unit: 'แผ่น', info: '1/1 · ปอนด์ 70g · 31×43' }] },
          { seq: 5, dept: 'FLD', detail: 'พับ 16 หน้า 10 ยก', targetSigs: 10, targetQty: 30000 },
          { seq: 6, dept: 'BND', subtype: 'ไสกาวใหญ่', detail: 'ไสกาวปกอ่อน', targetQty: 3000 },
          { seq: 7, dept: 'CUT', subtype: 'ตัดปลิวงานสำเร็จ', detail: 'ตัดเจียน 3 ด้าน', targetQty: 3000 },
          { seq: 8, dept: 'QC', targetQty: 3000 },
          { seq: 9, dept: 'PCK', detail: 'แพ็คห่อละ 20 เล่ม', targetQty: 150 }
        ] },
      { planShift: -1, job: { jobNo: 'DEMO-6912-002', jobName: 'กล่องสบู่สมุนไพร', customer: 'บริษัท ตัวอย่าง จำกัด', openDate: d(-6), dueDate: d(2), qty: 10000, unit: 'ใบ', size: '8x5x3 ซม.', paper: 'กล่องแป้งหลังเทา 350 แกรม', colors: '4/0', priority: '2' },
        steps: [
          { seq: 1, dept: 'PUR', subtype: 'สั่งกระดาษ', detail: 'กล่องแป้ง 350g', paperType: 'กล่องแป้งหลังเทา 350g', paperBrand: 'SCG', paperSize: '25x36', reams: 12, targetQty: 12, unit: 'รีม', _status: 'done' },
          { seq: 2, dept: 'GRA', _status: 'done' },
          { seq: 3, dept: 'PLT', unit: 'กรอบ', _status: 'done', items: [{ name: 'ตัวกล่อง (4/0)', target: 1, unit: 'กรอบ', info: '4 แผ่น/กรอบ' }] },
          { seq: 4, dept: 'PRN', subtype: 'พิมพ์ CD', detail: '4 สี 1 ยก', wasteAllow: 150, _status: 'in_progress', _good: 1200, _waste: 40, _sigs: 0, items: [
            { name: 'ยก 1 · ตัวกล่อง', sheets: 2500, after: 100, target: 2600, allow: 150, unit: 'แผ่น', info: '4/0 · กล่องแป้งหลังเทา 350g · 25×36' }] },
          { seq: 5, dept: 'LAM', subtype: 'เคลือบ PVC', detail: 'เคลือบ PVC ด้าน', targetQty: 2500 },
          { seq: 6, dept: 'DIE', subtype: 'Auto ไดคัท+ปั๊มนูน', detail: 'ไดคัทตามแบบ', targetQty: 10000 },
          { seq: 7, dept: 'DIE', subtype: 'ปะกาว', detail: 'ปะกาวข้าง', targetQty: 10000 },
          { seq: 8, dept: 'QC', targetQty: 10000 },
          { seq: 9, dept: 'PCK', targetQty: 20 }
        ] },
      { planShift: 3, job: { jobNo: 'DEMO-6912-003', jobName: 'สมุดโน้ตปกแข็ง ห่วง', customer: 'ร้านเครื่องเขียนตัวอย่าง', openDate: d(-1), dueDate: d(14), qty: 500, unit: 'เล่ม', size: 'A5', pages: '100', paper: 'ถนอมสายตา 80 แกรม', colors: '1/1', priority: '' },
        steps: [
          { seq: 1, dept: 'PUR', subtype: 'สั่งกระดาษ', detail: 'ถนอมสายตา 80g', paperType: 'ถนอมสายตา 80 แกรม', paperBrand: 'Green Read', paperSize: '31x43', reams: 8, targetQty: 8, unit: 'รีม', _status: 'in_progress', _good: 3, _waste: 0, _sigs: 0 },
          { seq: 2, dept: 'GRA' },
          { seq: 3, dept: 'PLT', unit: 'กรอบ', items: [{ name: 'เนื้อใน (1/1)', target: 3, unit: 'กรอบ', info: '2 แผ่น/กรอบ' }] },
          { seq: 4, dept: 'PRN', subtype: 'พิมพ์ Komori', items: [
            { name: 'ยก 1 · เนื้อใน', sheets: 1000, after: 50, target: 1050, allow: 50, unit: 'แผ่น', info: '1/1' },
            { name: 'ยก 2 · เนื้อใน', sheets: 1000, after: 50, target: 1050, allow: 50, unit: 'แผ่น', info: '1/1' },
            { name: 'ยก 3 · เนื้อใน', sheets: 1000, after: 50, target: 1050, allow: 50, unit: 'แผ่น', info: '1/1' }] },
          { seq: 5, dept: 'CUT', subtype: 'ตัดกระดาษเข้าเครื่อง', targetQty: 3200 },
          { seq: 6, dept: 'HCV', subtype: 'เจาะรูเข้าห่วง', targetQty: 500 },
          { seq: 7, dept: 'QC', targetQty: 500 },
          { seq: 8, dept: 'PCK', targetQty: 10 }
        ] }
    ];
    // งานที่อัปโหลดเข้าระบบแล้ว แต่ PPC ยังไม่ลงแผนผลิต
    samples.push(
      { draft: true, job: { jobNo: 'DEMO-6912-004', jobName: 'โบรชัวร์พับ 3 ตอน', customer: 'บริษัท ตัวอย่างการตลาด จำกัด', openDate: d(0), dueDate: d(4), qty: 5000, unit: 'แผ่น', size: 'A4 พับ 3', paper: 'อาร์ตมัน 128 แกรม', colors: '4/4', priority: '1' },
        steps: [{ seq: 1, dept: 'PUR', subtype: 'สั่งกระดาษ', paperType: 'อาร์ตมัน 128 แกรม', reams: 6, targetQty: 6, unit: 'รีม' }, { seq: 1, dept: 'GRA' }, { seq: 2, dept: 'PLT', unit: 'กรอบ', items: [{ name: 'ยก 1 (4/4)', target: 2, unit: 'กรอบ' }] },
          { seq: 3, dept: 'PRN', items: [{ name: 'ยก 1 · ตัวโบรชัวร์', sheets: 2500, after: 100, allow: 120, target: 2600, unit: 'แผ่น' }] }, { seq: 4, dept: 'FLD', targetQty: 5000 }, { seq: 5, dept: 'PCK' }] },
      { draft: true, job: { jobNo: 'DEMO-6912-005', jobName: 'สติ๊กเกอร์ฉลากขวด', customer: 'ร้านกาแฟตัวอย่าง', openDate: d(0), dueDate: d(12), qty: 3000, unit: 'ดวง', size: '6×4 ซม.', paper: 'สติ๊กเกอร์ PP', colors: '4/0', priority: '' },
        steps: [] }
    );
    samples.forEach(function (smp) {
      if (store.read('Jobs').some(function (j) { return j.jobNo === smp.job.jobNo; })) return;
      var saved = api.saveJob(token, smp.job, smp.steps, { draft: smp.draft });
      saved.steps.forEach(function (st, i) {
        var src = smp.steps.filter(function (x) { return x.seq === st.seq && x.dept === st.dept && (x.subtype || '') === st.subtype; })[0];
        // วันเริ่ม–จบ/ชม. ตามแผน (ตัวอย่างสำหรับหน้า "ตรวจแผนรายแผนก")
        if (!smp.draft && st.dept !== 'DLV' && (!src || src._status !== 'done')) {
          var k0 = smp.planShift || 0, s0 = st.seq - 4 + k0, len = st.dept === 'PRN' || st.dept === 'BND' ? 1 : 0, its = st.items.length ? st.items : [{ name: st.subtype || st.dept, target: st.targetQty || st.reams || 1, unit: st.unit }];
          its.forEach(function (it, n) { it.ps = d(s0 + (st.dept === 'PRN' ? n % 2 : 0)); it.pe = d(s0 + len + (st.dept === 'PRN' ? n % 2 : 0)); it.hrs = st.dept === 'PRN' ? 3.5 : st.dept === 'GRA' || st.dept === 'PUR' ? 0 : 2; });
          st.items = normItems(its);
          store.update('Steps', 'stepId', st.stepId, { items: JSON.stringify(st.items) });
        }
        if (!src || !src._status || src._status === 'ready') return;
        var ago = function (min) { return new Date(Date.now() - min * 60000).toISOString(); };
        var p = { status: src._status, startedAt: ago(src._status === 'done' ? 300 : 95), assignee: st.dept.toLowerCase() };
        if (src._status === 'done') { p.finishedAt = nowIso(); p.goodQty = st.targetQty || st.reams || 1; }
        if (src._good) {
          p.goodQty = src._good; p.wasteQty = src._waste; p.doneSigs = src._sigs;
          if (st.items.length) { st.items[0].good = src._good; st.items[0].waste = src._waste; p.items = JSON.stringify(st.items); }
          // ประวัติยอดผลิตวันนี้ (ให้หน้ามอนิเตอร์มีข้อมูล)
          var u0 = { username: st.dept.toLowerCase() }, itName = st.items.length ? st.items[0].name : '';
          store.insert('Logs', { logId: store.uuid(), stepId: st.stepId, jobId: st.jobId, dept: st.dept, username: u0.username, at: ago(95), action: 'start', good: 0, waste: 0, sigs: 0, note: '', item: '' });
          store.insert('Logs', { logId: store.uuid(), stepId: st.stepId, jobId: st.jobId, dept: st.dept, username: u0.username, at: ago(12), action: 'output', good: src._good, waste: src._waste || 0, sigs: 0, note: '', item: itName });
        }
        if (src._status === 'done' && st.items.length) {
          st.items.forEach(function (it) { it.good = it.target; it.done = true; }); p.items = JSON.stringify(st.items);
          p.goodQty = st.items.reduce(function (a, it) { return a + it.good; }, 0); p.doneSigs = st.items.length;
        }
        store.update('Steps', 'stepId', st.stepId, p);
      });
      created.push(smp.job.jobNo);
    });
    return created;
  };

  return api;
}
