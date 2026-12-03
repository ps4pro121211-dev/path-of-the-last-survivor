#!/usr/bin/env node
/** ทดสอบตรรกะหลัก (Core.gs) + ตัวอ่านใบสั่ง (parser) ด้วย Node:  node tools/test.js */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('assert');
const crypto = require('crypto');
const root = path.join(__dirname, '..');

const ctx = { console, crypto: { randomUUID: () => crypto.randomUUID() } };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(root, 'apps-script/Core.gs'), 'utf8'), ctx);
const html = fs.readFileSync(path.join(root, 'apps-script/Index.html'), 'utf8');
vm.runInContext(html.split('/* PARSER-START */')[1].split('/* PARSER-END */')[0], ctx);
// LocalStore + sha256 จาก build-demo (จำลอง localStorage)
const demoSrc = fs.readFileSync(path.join(root, 'tools/build-demo.js'), 'utf8');
const ls = {}; ctx.localStorage = { getItem: k => ls[k] ?? null, setItem: (k, v) => { ls[k] = v; }, removeItem: k => { delete ls[k]; } };
ctx.window = ctx;
const localStoreCode = eval('`' + demoSrc.split('const localStore = `')[1].split('`;\n')[0] + '`');
vm.runInContext(localStoreCode, ctx);

let n = 0; const t = (name, fn) => { fn(); n++; console.log('✓', name); };

t('sha256 ตรงกับ node crypto', () => {
  for (const s of ['', 'abc', 'salt|admin1234', 'ภาษาไทย ทดสอบ']) {
    assert.strictEqual(ctx.sha256(s), crypto.createHash('sha256').update(s, 'utf8').digest('hex'));
  }
});

const api = (m, ...a) => ctx.DemoBackend.api(m, a);
let admin, tok;
t('login admin เริ่มต้น', () => { admin = api('login', 'admin', 'admin1234'); tok = admin.token; assert.ok(tok); assert.strictEqual(admin.defaultPassword, true); });
t('ลงทะเบียน -> รออนุมัติ -> login ไม่ได้', () => {
  api('register', { username: 'somchai', password: 'pass1', displayName: 'สมชาย', dept: 'PRN' });
  assert.throws(() => api('login', 'somchai', 'pass1'), /รอการอนุมัติ/);
  api('updateUser', tok, 'somchai', { status: 'approved' });
  assert.ok(api('login', 'somchai', 'pass1').token);
});
t('ผู้ใช้ทั่วไปเรียก admin API ไม่ได้ / ดูแผนกอื่นไม่ได้', () => {
  const u = api('login', 'somchai', 'pass1').token;
  assert.throws(() => api('listUsers', u), /ผู้ดูแล/);
  assert.throws(() => api('deptQueue', u, 'FLD'), /แผนกตัวเอง/);
  assert.ok(Array.isArray(api('deptQueue', u, 'PRN')));
});

let job;
t('สร้างงาน + ลำดับขนาน (ออดิมา/เพลท ลำดับเดียวกัน)', () => {
  job = api('saveJob', tok, { jobNo: 'J-001', jobName: 'โบรชัวร์', customer: 'ลูกค้า A', dueDate: '2026-12-10', qty: 1000 }, [
    { seq: 1, dept: 'GRA' }, { seq: 2, dept: 'ODM' }, { seq: 2, dept: 'PLT' }, { seq: 3, dept: 'PRN', targetSigs: 2, targetQty: 2000 }, { seq: 4, dept: 'FLD' }
  ]);
  const st = Object.fromEntries(job.steps.map(s => [s.dept, s.stage]));
  assert.deepStrictEqual(st, { GRA: 'ready', ODM: 'upcoming', PLT: 'upcoming', PRN: 'upcoming', FLD: 'upcoming' });
  assert.throws(() => api('saveJob', tok, { jobNo: 'J-001' }, []), /มีอยู่แล้ว/);
});
t('ไหลงานผ่านแผนก + บันทึกยอดดี/เสีย/ยก', () => {
  const id = d => job.steps.find(s => s.dept === d).stepId;
  const u = api('login', 'somchai', 'pass1').token;
  assert.throws(() => api('startStep', u, id('PRN')), /ยังไม่พร้อม/);
  api('logProduction', tok, id('GRA'), { complete: true });
  let j = api('getJob', tok, job.jobId);
  assert.strictEqual(j.steps.find(s => s.dept === 'ODM').stage, 'ready');
  assert.strictEqual(j.steps.find(s => s.dept === 'PLT').stage, 'ready');
  api('completeStep', tok, id('ODM'));
  j = api('getJob', tok, job.jobId);
  assert.strictEqual(j.steps.find(s => s.dept === 'PRN').stage, 'upcoming'); // ยังรอเพลท
  api('completeStep', tok, id('PLT'));
  api('startStep', u, id('PRN'));
  api('logProduction', u, id('PRN'), { good: 1200, waste: 30, sigs: 1, note: 'ยกแรก' });
  api('logProduction', u, id('PRN'), { good: 900, waste: 12, sigs: 1, complete: true });
  j = api('getJob', tok, job.jobId);
  const p = j.steps.find(s => s.dept === 'PRN');
  assert.deepStrictEqual([p.goodQty, p.wasteQty, p.doneSigs, p.stage], [2100, 42, 2, 'done']);
  assert.strictEqual(j.steps.find(s => s.dept === 'FLD').stage, 'ready');
  assert.ok(j.logs.length >= 5);
  api('completeStep', tok, id('FLD'));
  assert.strictEqual(api('getJob', tok, job.jobId).status, 'completed');
});
t('แก้ไขงานแล้วยอดเดิมไม่หาย', () => {
  const j = api('getJob', tok, job.jobId);
  const steps = j.steps.map(s => ({ ...s }));
  steps.push({ seq: 5, dept: 'PCK' });
  const saved = api('saveJob', tok, { ...j, steps: undefined }, steps);
  assert.strictEqual(saved.steps.find(s => s.dept === 'PRN').goodQty, 2100);
  assert.strictEqual(saved.status, 'active');
  assert.strictEqual(saved.steps.find(s => s.dept === 'PCK').stage, 'ready');
});
t('seedDemo สร้างผู้ใช้ทุกแผนก + งานตัวอย่าง', () => {
  const r = api('seedDemo', tok);
  assert.ok(r.includes('prn') && r.includes('DEMO-6912-001'));
  const q = api('deptQueue', api('login', 'plt', '1234').token, 'PLT');
  assert.ok(q.some(x => x.step.stage === 'ready'));
  const counts = api('overview', tok);
  assert.ok(counts.PRN.in_progress >= 1);
});

t('อ่านใบสั่งจากข้อความ', () => {
  const settings = {}; Object.assign(settings, ctx.DEFAULT_PARSER);
  const depts = ctx.DEFAULT_DEPARTMENTS.map(d => ({ ...d, active: true }));
  const text = [
    'ใบสั่งผลิต   บริษัท โรงพิมพ์ตัวอย่าง จำกัด',
    'เลขที่ใบสั่ง: JO-6912/0045     วันที่เปิดใบสั่ง: 2/12/2569',
    'ชื่องาน: หนังสือรุ่น โรงเรียนตัวอย่าง 2569',
    'ลูกค้า: โรงเรียนตัวอย่างวิทยา     กำหนดส่ง: 20 ธ.ค. 2569',
    'จำนวน: 1,500 เล่ม   ขนาด: A4   จำนวนหน้า: 120',
    'กระดาษเนื้อใน: อาร์ตมัน 128 แกรม Double A 31x43" จำนวน 45 รีม',
    'งานกราฟฟิค: จัดหน้าตามไฟล์ลูกค้า ส่งปรู๊ฟออดิมา',
    'เพลท CTP 16 แผ่น',
    'พิมพ์ 4 สี เครื่อง 3 จำนวน 8 ยก เผื่อเสีย 300',
    'พับ 16 หน้า 8 ยก',
    'เข้าเล่ม ไสกาว',
    'เคลือบ PVC ด้าน เฉพาะปก',
    'แพ็คกล่องละ 20 เล่ม'
  ].join('\n');
  const r = ctx.parseOrderText(text, settings, depts);
  assert.strictEqual(r.job.jobNo, 'JO-6912/0045');
  assert.strictEqual(r.job.jobName, 'หนังสือรุ่น โรงเรียนตัวอย่าง 2569');
  assert.strictEqual(r.job.customer, 'โรงเรียนตัวอย่างวิทยา');
  assert.strictEqual(r.job.openDate, '2026-12-02');
  assert.strictEqual(r.job.dueDate, '2026-12-20');
  assert.strictEqual(r.job.qty, '1500');
  assert.strictEqual(r.job.unit, 'เล่ม');
  const codes = r.steps.map(s => s.seq + s.dept).join(',');
  assert.ok(/PUR/.test(codes) && /GRA/.test(codes) && /ODM/.test(codes) && /PLT/.test(codes) && /PRN/.test(codes) && /FLD/.test(codes) && /BND/.test(codes) && /LAM/.test(codes) && /PCK/.test(codes), codes);
  const odm = r.steps.find(s => s.dept === 'ODM'), plt = r.steps.find(s => s.dept === 'PLT');
  assert.strictEqual(odm.seq, plt.seq);
  const prn = r.steps.find(s => s.dept === 'PRN');
  assert.strictEqual(prn.subtype, 'เครื่องพิมพ์ 3'); assert.strictEqual(prn.targetSigs, '8'); assert.strictEqual(prn.wasteAllow, '300');
  const pur = r.steps.find(s => s.dept === 'PUR');
  assert.deepStrictEqual([pur.paperBrand, pur.paperSize, pur.reams], ['Double A', '31x43', '45']);
  assert.strictEqual(r.steps.find(s => s.dept === 'FLD').targetSigs, '8');
  assert.strictEqual(r.steps.find(s => s.dept === 'BND').subtype, 'ไสกาว');
  assert.strictEqual(r.steps.find(s => s.dept === 'LAM').subtype, 'PVC');
});
t('แปลงวันที่', () => {
  assert.strictEqual(ctx.parseThaiDate('15/01/70'), '2027-01-15');
  assert.strictEqual(ctx.parseThaiDate('2026-03-04'), '2026-03-04');
  assert.strictEqual(ctx.parseThaiDate('5 มกราคม 2570'), '2027-01-05');
  assert.strictEqual(ctx.parseThaiDate('๑๒/๑๒/๒๕๖๙'), '2026-12-12');
  assert.strictEqual(ctx.parseThaiDate('ไม่มีวันที่'), '');
});
// ข้อความจาก PDF จริงที่วรรณยุกต์หาย
{
  const settings = Object.assign({}, ctx.DEFAULT_PARSER);
  const depts = ctx.DEFAULT_DEPARTMENTS.map(d => ({ ...d, active: true }));
  const text = 'เลขที่ใบสั่ง: JO-6912/0077   วันที่เปิดใบสั่ง: 01/12/2569\nชื่องาน: แคตตาล็อกสินคา 2027   กําหนดสง: 18/12/2569\nลูกคา: บริษัท ทดสอบ จํากัด   จํานวน: 2,000 เลม\nกระดาษ: อารตมัน 120 แกรม SCG 31x43 จํานวน 60 รีม\nพิมพ 4 สี เครื่อง 2 จํานวน 6 ยก เผื่อเสีย 250\nแพ็คหอละ 50 เลม\n5 กุมภาพันธ 2570';
  const r = ctx.parseOrderText(text, settings, depts);
  assert.deepStrictEqual(
    [r.job.jobName, r.job.dueDate, r.job.customer, r.job.qty, r.job.unit],
    ['แคตตาล็อกสินคา 2027', '2026-12-18', 'บริษัท ทดสอบ จำกัด', '2000', 'เล่ม']);
  const prn = r.steps.find(s => s.dept === 'PRN');
  assert.deepStrictEqual([prn.subtype, prn.targetSigs, prn.wasteAllow], ['เครื่องพิมพ์ 2', '6', '250']);
  assert.ok(r.steps.find(s => s.dept === 'PCK'));
  assert.strictEqual(ctx.parseThaiDate('5 กุมภาพันธ 2570'), '2027-02-05');
  n++; console.log('✓ PDF ที่วรรณยุกต์หาย');
}
{
  // ตัวอักษร PUA จาก PDF (U+F70B = ไม้โท เลื่อนตำแหน่ง) + "ํา"
  const raw = 'ลูกค' + String.fromCharCode(0xF70B) + 'า: บริษัท ทดสอบ จ' + String.fromCharCode(0x0E4D) + 'ากัด\nก' + String.fromCharCode(0x0E4D) + 'าหนดส' + String.fromCharCode(0xF70A) + 'ง: 18/12/2569';
  assert.strictEqual(ctx.fixThaiText(raw), 'ลูกค้า: บริษัท ทดสอบ จำกัด\nกำหนดส่ง: 18/12/2569');
  const r = ctx.parseOrderText(raw, Object.assign({}, ctx.DEFAULT_PARSER), []);
  assert.deepStrictEqual([r.job.customer, r.job.dueDate], ['บริษัท ทดสอบ จำกัด', '2026-12-18']);
  console.log('✓ แปลงอักษร PUA ของ PDF ภาษาไทย');
}

// ---------- AI (Gemini) — จำลองเซิร์ฟเวอร์ด้วย XMLHttpRequest ปลอม ----------
{
  const calls = [];
  let reply = { status: 200, body: {} };
  ctx.XMLHttpRequest = class {
    open(m, url, sync) { this.url = url; this.headers = {}; assert.strictEqual(sync, false); }
    setRequestHeader(k, v) { this.headers[k] = v; }
    send(b) { calls.push({ url: this.url, headers: this.headers, body: JSON.parse(b) }); this.status = reply.status; this.responseText = JSON.stringify(reply.body); }
  };
  const answer = t => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: t }] } }] } });
  const user = api('login', 'prn', '1234').token;

  t('AI: ยังไม่ตั้ง key -> แจ้งเตือน, ผู้ใช้ทั่วไปตั้ง key ไม่ได้', () => {
    assert.strictEqual(api('bootstrap', tok).ai.enabled, false);
    assert.throws(() => api('aiChat', tok, [{ role: 'user', text: 'สวัสดี' }]), /ยังไม่ได้ตั้งค่า Gemini/);
    assert.throws(() => api('saveAiConfig', user, { apiKey: 'x' }), /ผู้ดูแล/);
    const st = api('saveAiConfig', tok, { apiKey: 'AIzaTESTKEY1234', model: '' });
    assert.deepStrictEqual([st.enabled, st.keyHint, st.model], [true, '••••1234', 'gemini-2.5-flash']);
    assert.ok(!JSON.stringify(api('bootstrap', user)).includes('AIzaTESTKEY'), 'key must not leak to client');
  });
  t('AI: อ่าน PDF -> JSON ถูกทำความสะอาด (รหัสแผนก/ตัวเลือกย่อย/พ.ศ.)', () => {
    reply = answer('```json\n' + JSON.stringify({
      job: { jobNo: 'JO-77', jobName: 'แคตตาล็อก', customer: 'บ.ทดสอบ', openDate: '2569-12-01', dueDate: '2026-12-18', qty: '2,000', unit: 'เล่ม' },
      steps: [{ seq: 1, dept: 'gra' }, { seq: 2, dept: 'ODM' }, { seq: 2, dept: 'PLT' },
        { seq: 3, dept: 'PRN', subtype: 'เครื่องพิมพ์ 2', targetSigs: 6, wasteAllow: 250 }, { seq: 4, dept: 'XXX' }, { seq: 4, dept: 'BND', subtype: 'มั่ว' }]
    }) + '\n```');
    const r = api('aiParsePdf', tok, 'JVBERi0=', 'ข้อความ');
    const c = calls[calls.length - 1];
    assert.ok(c.url.includes('models/gemini-2.5-flash:generateContent'));
    assert.strictEqual(c.headers['x-goog-api-key'], 'AIzaTESTKEY1234');
    assert.strictEqual(c.body.contents[0].parts[0].inline_data.mime_type, 'application/pdf');
    assert.strictEqual(c.body.generationConfig.responseMimeType, 'application/json');
    assert.deepStrictEqual([r.job.jobNo, r.job.openDate, r.job.dueDate, r.job.qty], ['JO-77', '2026-12-01', '2026-12-18', 2000]);
    assert.deepStrictEqual(Array.from(r.steps, s => s.seq + s.dept + (s.subtype ? ':' + s.subtype : '')), ['1GRA', '2ODM', '2PLT', '3PRN:เครื่องพิมพ์ 2', '4BND']);
    assert.throws(() => api('aiParsePdf', user, 'JVBERi0='), /ผู้ดูแล/);
  });
  t('AI แชท: admin เห็นทุกงาน / แผนกเห็นเฉพาะงานของตัวเอง', () => {
    reply = answer('งาน DEMO-6912-002 อยู่ที่แผนกพิมพ์');
    const r = api('aiChat', tok, [{ role: 'user', text: 'งานไหนด่วน?' }]);
    assert.strictEqual(r.text, 'งาน DEMO-6912-002 อยู่ที่แผนกพิมพ์');
    let sys = calls[calls.length - 1].body.systemInstruction.parts[0].text;
    assert.ok(sys.includes('DEMO-6912-001') && sys.includes('DEMO-6912-002') && sys.includes('ยก'));
    api('saveJob', tok, { jobNo: 'ONLY-GRA', jobName: 'งานเฉพาะกราฟฟิค' }, [{ seq: 1, dept: 'GRA' }]);
    api('aiChat', user, [{ role: 'user', text: 'ถามก่อน' }, { role: 'model', text: 'ตอบ' }, { role: 'user', text: 'งานฉัน?' }]);
    const body = calls[calls.length - 1].body;
    sys = body.systemInstruction.parts[0].text;
    assert.ok(!sys.includes('ONLY-GRA'), 'dept user must not see other departments\' jobs');
    assert.ok(sys.includes('DEMO-6912-002'));
    assert.deepStrictEqual(Array.from(body.contents, x => x.role), ['user', 'model', 'user']);
  });
  t('AI: ข้อความผิดพลาดที่เข้าใจง่าย (โควตาเต็ม / โมเดลไม่พบ)', () => {
    reply = { status: 429, body: { error: { message: 'quota' } } };
    assert.throws(() => api('aiChat', tok, [{ role: 'user', text: 'x' }]), /โควตา/);
    reply = { status: 404, body: {} };
    assert.throws(() => api('aiTest', tok), /ไม่พบรุ่นโมเดล/);
  });
}

t('แผนกเห็นเฉพาะงานของแผนกตัวเอง (ภาพรวม/รายละเอียด/เส้นทาง)', () => {
  const plt = api('login', 'plt', '1234').token;
  assert.throws(() => api('listJobs', plt, {}), /ผู้ดูแล/);
  assert.throws(() => api('overview', plt), /ผู้ดูแล/);
  const q = api('deptQueue', plt, 'PLT');
  assert.ok(q.length && q.every(x => x.step.dept === 'PLT' && x.route.length === 0));
  const job = api('getJob', plt, q[0].job.jobId);
  assert.ok(job.limited && job.steps.length && job.steps.every(s => s.dept === 'PLT'));
  assert.ok(job.logs.every(l => l.dept === 'PLT'));
  assert.strictEqual(job.rawText, undefined); assert.strictEqual(job.pdfUrl, undefined);
  const onlyGra = api('listJobs', tok, { status: 'all' }).find(j => j.jobNo === 'ONLY-GRA');
  assert.throws(() => api('getJob', plt, onlyGra.jobId), /ไม่มีขั้นตอนของแผนกคุณ/);
  // admin ยังเห็นครบ
  const full = api('getJob', tok, q[0].job.jobId);
  assert.ok(full.steps.some(s => s.dept !== 'PLT') && !full.limited);
  assert.ok(api('deptQueue', tok, 'PLT')[0].route.length > 1);
});

t('บันทึกยอดแยกยกพิมพ์ / เพลทนับเป็นกรอบ', () => {
  const j = api('saveJob', tok, { jobNo: 'J-ITEM', jobName: 'หนังสือ', customer: 'ลูกค้า C', qty: 500 }, [
    { seq: 1, dept: 'PLT', items: [{ name: 'ยก 1 · ปก (4/0)', target: 1 }, { name: 'ยก 2 · เนื้อใน (4/4)', target: 2 }] },
    { seq: 2, dept: 'PRN', items: [{ name: 'ยก 1 · ปก', sheets: 500, after: 100, allow: 150, target: 600 }, { name: 'ยก 2 · เนื้อใน', sheets: 1000, after: 50, allow: 100, target: 1050 }] }
  ]);
  const plt = j.steps.find(s => s.dept === 'PLT'), prn = j.steps.find(s => s.dept === 'PRN');
  assert.strictEqual(plt.unit, 'กรอบ'); assert.strictEqual(plt.targetQty, 3);
  assert.strictEqual(prn.targetSigs, 2); assert.strictEqual(prn.targetQty, 1650);
  api('logProduction', tok, plt.stepId, { items: [{ i: 0, good: 1, done: true }, { i: 1, good: 2, done: true }], complete: true });
  api('logProduction', tok, prn.stepId, { items: [{ i: 0, good: 600, waste: 40, done: true }, { i: 1, good: 300, waste: 5 }] });
  api('logProduction', tok, prn.stepId, { items: [{ i: 1, good: 750, waste: 20, done: true }] });
  let g = api('getJob', tok, j.jobId), p = g.steps.find(s => s.dept === 'PRN');
  assert.strictEqual(p.goodQty, 1650); assert.strictEqual(p.wasteQty, 65); assert.strictEqual(p.doneSigs, 2);
  assert.deepStrictEqual(Array.from(p.items, x => [x.good, x.waste, x.done]), [[600, 40, true], [1050, 25, true]]);
  assert.ok(g.logs.some(l => l.item === 'ยก 2 · เนื้อใน' && l.good === 750));
  // แก้ไขงาน (เพิ่มยก) ยอดเดิมของแต่ละยกต้องยังอยู่
  const steps = g.steps.map(s => Object.assign({}, s, { items: Array.from(s.items) }));
  steps[1].items.push({ name: 'ยก 3 · แทรก', sheets: 200, after: 0, allow: 20, target: 200 });
  g = api('saveJob', tok, g, steps);
  p = g.steps.find(s => s.dept === 'PRN');
  assert.strictEqual(p.items.length, 3); assert.strictEqual(p.items[0].good, 600); assert.strictEqual(p.goodQty, 1650); assert.strictEqual(p.targetSigs, 3);
});

t('อ่านใบสั่งผลิตแบบตาราง (ERP) ตามตำแหน่งคอลัมน์', () => {
  // จำลองชิ้นข้อความจาก pdf.js: s, x, y, w, h  (\u0000 = วรรณยุกต์ที่ PDF ทำหาย)
  const T = [], put = (y, h, ...cells) => cells.forEach(([x, s]) => T.push({ s, x, y, w: s.length * h * 0.45, h }));
  put(800, 36, [20, 'A6909999']); put(780, 9, [400, 'เลขที\u0000 A6909999'], [480, 'QT-2569-00001']);
  put(700, 8.25, [19, 'ลูกค้า'], [162, 'ชื\u0000องาน'], [305, 'จำนวนสั\u0000งผลิต'], [448, 'ขนาดสำเร็จ']);
  put(688, 10, [19, 'บริษัท ทดสอบ'], [162, 'หนังสือเรียน'], [305, '200 + แถม 20 = 220 เล่ม'], [448, 'A4']);
  put(674, 10, [19, 'จำกัด']);
  put(650, 8.25, [19, 'จำนวนหน้า'], [162, 'วันที\u0000ออกใบสั\u0000งผลิต'], [305, 'กำหนดส่ง'], [448, 'ฝ\u0000ายขาย']);
  put(638, 10, [19, '64 หน้า'], [162, '02 ธ.ค. 69'], [305, '11 ธ.ค. 69'], [448, 'คุณเอ']);
  put(600, 11, [34, '1'], [50, 'ก่อนพิมพ์'], [100, '· Pre-Press']);
  put(580, 10, [29, 'เพลท']);
  put(560, 9, [33, 'ยกที\u0000'], [80, 'ส่วนประกอบ'], [160, 'จำนวนเพลท'], [250, 'สีหน้า/หลัง']);
  put(540, 10, [33, '1'], [80, 'ปก'], [160, '4 แผ่น / 1 กรอบ'], [250, '4/0']);
  put(520, 10, [33, '2'], [80, 'เนื\u0000อใน'], [160, '8 แผ่น / 2 กรอบ'], [250, '4/4']);
  put(480, 8.6, [31, 'ผู้รับทราบ'], [239, 'วันที\u0000']);
  put(460, 11, [34, '2'], [50, 'พิมพ์'], [100, '· Press']);
  put(440, 10, [29, 'พิมพ์']);
  put(420, 9, [33, 'ยกที\u0000'], [80, 'ส่วนประกอบ'], [160, 'สีหน้า/หลัง'], [250, 'แผ่นพิมพ์'], [320, 'เผื\u0000อพิมพ์'], [390, 'เผื\u0000อหลัง']);
  put(400, 10, [33, '1'], [80, 'ปก'], [160, '4/0'], [250, '500'], [320, '150'], [390, '100']);
  put(380, 10, [33, '2'], [80, 'เนื\u0000อใน'], [160, '4/4'], [250, '1,000'], [320, '80'], [390, '50']);
  put(340, 8.6, [31, 'ผู้รับทราบ'], [239, 'วันที\u0000']);
  put(300, 10, [29, 'ใบสั\u0000งผลิต']);
  const pages = [ctx.buildLines(T)];
  assert.ok(ctx.isErpOrder(pages));
  const depts = ctx.DEFAULT_DEPARTMENTS.map(d => Object.assign({ active: true }, d));
  const r = ctx.parseErpOrder(pages, depts);
  assert.strictEqual(r.job.jobNo, 'A6909999');
  assert.strictEqual(r.job.customer, 'บริษัท ทดสอบ จำกัด');
  assert.strictEqual(r.job.jobName, 'หนังสือเรียน');
  assert.strictEqual(r.job.qty, 220); assert.strictEqual(r.job.unit, 'เล่ม');
  assert.strictEqual(r.job.openDate, '2026-12-02'); assert.strictEqual(r.job.dueDate, '2026-12-11');
  assert.ok(/ฝ่ายขาย: คุณเอ/.test(r.job.note));
  const plt = r.steps.find(s => s.dept === 'PLT'), prn = r.steps.find(s => s.dept === 'PRN');
  assert.strictEqual(plt.unit, 'กรอบ'); assert.strictEqual(plt.targetQty, 3);
  assert.deepStrictEqual(Array.from(plt.items, x => x.target), [1, 2]);
  assert.strictEqual(plt.items[1].name, 'ยก 2 เนื้อใน (4/4)');
  assert.strictEqual(prn.targetSigs, 2); assert.strictEqual(prn.targetQty, 1650); assert.strictEqual(prn.wasteAllow, 230);
  assert.deepStrictEqual(Array.from(prn.items, x => [x.name, x.sheets, x.after, x.allow, x.target]), [['ยก 1 · ปก', 500, 100, 150, 600], ['ยก 2 · เนื้อใน', 1000, 50, 80, 1050]]);
  assert.ok(plt.seq < prn.seq);
  assert.ok(r.steps.some(s => s.dept === 'GRA') && r.steps.some(s => s.dept === 'QC'));
  // ใบสั่งทั่วไป (ไม่ใช่ตาราง ERP) ต้องไม่ถูกตรวจจับผิด
  assert.ok(!ctx.isErpOrder([ctx.buildLines([{ s: 'ใบสั่งงาน เลขที่ J-1', x: 10, y: 700, w: 100, h: 12 }])]));
});

t('มอนิเตอร์ PPC: แผนกไหนกำลังทำอะไร / งานรอ / ยอดวันนี้', () => {
  const u = api('login', 'somchai', 'pass1').token;
  assert.throws(() => api('monitor', u), /ผู้ดูแล/);
  const m = api('monitor', tok).depts;
  const prn = m.find(r => r.dept === 'PRN');
  assert.ok(prn && Array.isArray(prn.working) && Array.isArray(prn.ready) && Array.isArray(prn.upcoming));
  const w = prn.working.find(x => x.jobNo === 'J-ITEM');
  assert.ok(w, 'งาน J-ITEM กำลังผลิตที่แผนกพิมพ์');
  assert.strictEqual(w.itemsTotal, 3); assert.strictEqual(w.itemsDone, 2); assert.strictEqual(w.currentItem, 'ยก 3 · แทรก');
  assert.ok(w.last && w.last.at);
  assert.ok(prn.today.good >= 1650);
  assert.ok(!m.some(r => r.dept === 'PPC'));
});

t('ยอดติดลบ: พนักงานทำไม่ได้ / PPC แก้ยอดได้แต่ไม่ต่ำกว่า 0 / ชื่อยกซ้ำกันไม่ปนยอด', () => {
  const j = api('saveJob', tok, { jobNo: 'J-NEG', jobName: 'ทดสอบ' }, [{ seq: 1, dept: 'PRN', items: [{ name: 'ยก A', target: 100 }, { name: 'ยก A', target: 100 }] }]);
  const st = j.steps[0];
  api('updateUser', tok, 'somchai', { dept: 'PRN' });
  const u = api('login', 'somchai', 'pass1').token;
  api('logProduction', u, st.stepId, { items: [{ i: 0, good: 50 }, { i: 1, good: 80 }] });
  assert.throws(() => api('logProduction', u, st.stepId, { items: [{ i: 0, good: -10 }] }), /ติดลบ/);
  api('logProduction', tok, st.stepId, { items: [{ i: 0, good: -999 }] });
  let s2 = api('getJob', tok, j.jobId).steps[0];
  assert.deepStrictEqual(Array.from(s2.items, x => x.good), [0, 80]); assert.strictEqual(s2.goodQty, 80);
  const g = api('getJob', tok, j.jobId);
  s2 = api('saveJob', tok, g, g.steps.map(x => Object.assign({}, x, { items: Array.from(x.items) }))).steps[0];
  assert.deepStrictEqual(Array.from(s2.items, x => x.good), [0, 80]);
});

t('อัปโหลดเข้าระบบก่อน (รอลงแผน) -> แผนกยังไม่เห็น -> PPC ลงแผน -> แผนกเห็นงาน', () => {
  const u = api('login', 'somchai', 'pass1').token; // แผนกพิมพ์
  const j = api('saveJob', tok, { jobNo: 'J-PLAN', jobName: 'รอลงแผน', dueDate: '2026-12-20' }, [{ seq: 1, dept: 'PRN', targetQty: 100 }], { draft: true });
  assert.strictEqual(j.status, 'planning');
  const empty = api('saveJob', tok, { jobNo: 'J-PLAN2', jobName: 'ไม่มีขั้นตอน' }, [], { draft: true });
  assert.ok(!api('deptQueue', u, 'PRN').some(x => x.job.jobNo === 'J-PLAN'));
  assert.throws(() => api('getJob', u, j.jobId), /ยังไม่ลงแผน/);
  assert.throws(() => api('startStep', tok, j.steps[0].stepId), /ยังไม่ลงแผน/);
  assert.ok(api('bootstrap', tok).planningJobs >= 2);
  assert.ok(api('monitor', tok).planning >= 2);
  assert.ok(!api('monitor', tok).depts.find(r => r.dept === 'PRN').ready.some(x => x.jobNo === 'J-PLAN'));
  // แก้ไขร่างแล้วยังเป็นรอลงแผน
  const g = api('getJob', tok, j.jobId);
  assert.strictEqual(api('saveJob', tok, g, g.steps).status, 'planning');
  const r = api('releaseJobs', tok, [j.jobId, empty.jobId]);
  assert.deepStrictEqual(Array.from(r.released), ['J-PLAN']);
  assert.ok(/ยังไม่มีขั้นตอน/.test(r.errors[0]));
  assert.ok(api('deptQueue', u, 'PRN').some(x => x.job.jobNo === 'J-PLAN' && x.step.stage === 'ready'));
  assert.strictEqual(api('getJob', tok, j.jobId).plannedBy, 'admin');
  // ลงแผนผ่าน saveJob ที่ไม่มีขั้นตอน ไม่ได้
  const e = api('getJob', tok, empty.jobId);
  assert.throws(() => api('saveJob', tok, e, [], { release: true }), /อย่างน้อย 1 ขั้นตอน/);
  // ดึงกลับไปรอลงแผนได้ถ้ายังไม่เริ่มผลิต
  api('setJobStatus', tok, j.jobId, 'planning');
  assert.strictEqual(api('getJob', tok, j.jobId).status, 'planning');
  assert.throws(() => api('setJobStatus', tok, job.jobId, 'planning'), /เริ่มผลิตแล้ว/);
});
console.log(`\nผ่านทั้งหมด ${n} ชุดทดสอบ`);
