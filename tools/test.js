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
  assert.deepStrictEqual(st, { GRA: 'ready', ODM: 'upcoming', PLT: 'upcoming', PRN: 'upcoming', FLD: 'upcoming', DLV: 'upcoming' }); // งานใหม่จบที่จัดส่งเสมอ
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
  j = api('getJob', tok, job.jobId);
  assert.strictEqual(j.status, 'active'); // ยังไม่จัดส่ง
  assert.strictEqual(j.steps.find(s => s.dept === 'DLV').stage, 'ready');
  assert.ok(api('deptQueue', tok, 'DLV').some(q => q.jobId === job.jobId || (q.job && q.job.jobId === job.jobId)), 'งานต้องเข้าคิวแผนกจัดส่ง');
  api('completeStep', tok, id('DLV'));
  assert.strictEqual(api('getJob', tok, job.jobId).status, 'completed');
});
t('งานเก่าที่ไม่มีขั้นจัดส่ง -> PPC กดเพิ่มขั้นจัดส่งต่อท้าย / แก้งานแล้วลบจัดส่งออกได้', () => {
  const old = api('saveJob', tok, { jobNo: 'J-OLD', jobName: 'งานเก่า' }, [{ seq: 1, dept: 'PRN' }, { seq: 2, dept: 'PCK' }], { noDelivery: true });
  assert.ok(!old.steps.some(s => s.dept === 'DLV'));
  assert.ok(api('addDeliverySteps', tok) >= 1);
  let j = api('getJob', tok, old.jobId);
  assert.deepStrictEqual(Array.from(j.steps, s => s.seq + s.dept), ['1PRN', '2PCK', '3DLV']);
  assert.strictEqual(api('addDeliverySteps', tok), 0); // ไม่เพิ่มซ้ำ
  j = api('saveJob', tok, j, j.steps.filter(s => s.dept !== 'DLV'));
  assert.ok(!j.steps.some(s => s.dept === 'DLV'), 'แก้งานเดิมแล้วลบจัดส่งออกได้');
  api('deleteJob', tok, old.jobId);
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
    'พิมพ์ 4 สี เครื่อง Komori จำนวน 8 ยก เผื่อเสีย 300',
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
  assert.strictEqual(r.steps[r.steps.length - 1].dept, 'DLV'); // ทุกงานจบที่จัดส่ง
  const odm = r.steps.find(s => s.dept === 'ODM'), plt = r.steps.find(s => s.dept === 'PLT');
  assert.strictEqual(odm.seq, plt.seq);
  const prn = r.steps.find(s => s.dept === 'PRN');
  assert.strictEqual(prn.subtype, 'พิมพ์ Komori'); assert.strictEqual(prn.targetSigs, '8'); assert.strictEqual(prn.wasteAllow, '300');
  const pur = r.steps.find(s => s.dept === 'PUR');
  assert.deepStrictEqual([pur.paperBrand, pur.paperSize, pur.reams], ['Double A', '31x43', '45']);
  assert.strictEqual(r.steps.find(s => s.dept === 'FLD').targetSigs, '8');
  assert.ok(r.steps.find(s => s.dept === 'BND'));
  assert.strictEqual(r.steps.find(s => s.dept === 'LAM').subtype, 'เคลือบ PVC');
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
  const text = 'เลขที่ใบสั่ง: JO-6912/0077   วันที่เปิดใบสั่ง: 01/12/2569\nชื่องาน: แคตตาล็อกสินคา 2027   กําหนดสง: 18/12/2569\nลูกคา: บริษัท ทดสอบ จํากัด   จํานวน: 2,000 เลม\nกระดาษ: อารตมัน 120 แกรม SCG 31x43 จํานวน 60 รีม\nพิมพ 4 สี เครื่อง ZP2 จํานวน 6 ยก เผื่อเสีย 250\nแพ็คหอละ 50 เลม\n5 กุมภาพันธ 2570';
  const r = ctx.parseOrderText(text, settings, depts);
  assert.deepStrictEqual(
    [r.job.jobName, r.job.dueDate, r.job.customer, r.job.qty, r.job.unit],
    ['แคตตาล็อกสินคา 2027', '2026-12-18', 'บริษัท ทดสอบ จำกัด', '2000', 'เล่ม']);
  const prn = r.steps.find(s => s.dept === 'PRN');
  assert.deepStrictEqual([prn.subtype, prn.targetSigs, prn.wasteAllow], ['พิมพ์ ZP2', '6', '250']);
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

  t('AI: ยังไม่ตั้ง key -> ผู้ช่วยในระบบตอบแทน, ผู้ใช้ทั่วไปตั้ง key ไม่ได้', () => {
    assert.strictEqual(api('bootstrap', tok).ai.enabled, false);
    const ask = (tk, q) => api('aiChat', tk, [{ role: 'user', text: q }]);
    const hello = ask(tok, 'สวัสดี');
    assert.ok(hello.local && /ผู้ช่วยในระบบ/.test(hello.text));
    assert.ok(/กำหนดส่ง/.test(ask(tok, 'งานไหนใกล้ถึงกำหนดส่ง?').text));
    const any = api('listJobs', tok, {}).find(j => j.jobNo && j.status !== 'cancelled');
    const byNo = ask(tok, 'งาน ' + any.jobNo.toLowerCase() + ' อยู่ไหน');
    assert.ok(byNo.text.includes(any.jobNo) && byNo.text.includes('(#/job/' + any.jobId + ')'), byNo.text);
    assert.ok(/แผนกพิมพ์/.test(ask(tok, 'แผนกพิมพ์มีงานอะไรบ้าง').text));
    assert.ok(/กำลังผลิต/.test(ask(tok, 'แต่ละแผนกมีงานค้างเท่าไร').text));
    const ph = ask(tok, 'งานแยกตามหมวด').text;
    assert.ok(/ก่อนพิมพ์/.test(ph) && /หลังพิมพ์/.test(ph) && /จัดส่ง-ส่งซัพ/.test(ph), ph);
    assert.ok(/หลังพิมพ์/.test(ask(tok, 'งานหลังพิมพ์มีอะไรบ้าง').text));
    // พนักงานแผนก: ถามแผนกอื่นไม่ได้
    assert.ok(/เฉพาะงานของแผนก/.test(ask(user, 'แผนกพับมีงานอะไร').text));
    assert.throws(() => api('saveAiConfig', user, { apiKey: 'x' }), /ผู้ดูแล/);
    const st = api('saveAiConfig', tok, { apiKey: 'AIzaTESTKEY1234', model: '' });
    assert.deepStrictEqual([st.enabled, st.keyHint, st.model], [true, '••••1234', 'gemini-2.5-flash']);
    assert.ok(!JSON.stringify(api('bootstrap', user)).includes('AIzaTESTKEY'), 'key must not leak to client');
  });
  t('AI: อ่าน PDF -> JSON ถูกทำความสะอาด (รหัสแผนก/ตัวเลือกย่อย/พ.ศ.)', () => {
    reply = answer('```json\n' + JSON.stringify({
      job: { jobNo: 'JO-77', jobName: 'แคตตาล็อก', customer: 'บ.ทดสอบ', openDate: '2569-12-01', dueDate: '2026-12-18', qty: '2,000', unit: 'เล่ม' },
      steps: [{ seq: 1, dept: 'gra' }, { seq: 2, dept: 'ODM' }, { seq: 2, dept: 'PLT' },
        { seq: 3, dept: 'PRN', subtype: 'พิมพ์ ZP2', targetSigs: 6, wasteAllow: 250 }, { seq: 4, dept: 'XXX' }, { seq: 4, dept: 'BND', subtype: 'มั่ว' }]
    }) + '\n```');
    const r = api('aiParsePdf', tok, 'JVBERi0=', 'ข้อความ');
    const c = calls[calls.length - 1];
    assert.ok(c.url.includes('models/gemini-2.5-flash:generateContent'));
    assert.strictEqual(c.headers['x-goog-api-key'], 'AIzaTESTKEY1234');
    assert.strictEqual(c.body.contents[0].parts[0].inline_data.mime_type, 'application/pdf');
    assert.strictEqual(c.body.generationConfig.responseMimeType, 'application/json');
    assert.deepStrictEqual([r.job.jobNo, r.job.openDate, r.job.dueDate, r.job.qty], ['JO-77', '2026-12-01', '2026-12-18', 2000]);
    assert.deepStrictEqual(Array.from(r.steps, s => s.seq + s.dept + (s.subtype ? ':' + s.subtype : '')), ['1GRA', '2ODM', '2PLT', '3PRN:พิมพ์ ZP2', '4BND']);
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
  put(320, 11, [34, '4'], [50, 'จัดส่ง'], [100, '· Delivery']);
  put(305, 10, [29, 'จัดส่ง']);
  put(290, 9, [33, 'วันที\u0000จัดส่ง'], [110, 'จำนวน'], [170, 'วิธีส่ง'], [240, 'สถานที\u0000จัดส่ง']);
  put(275, 10, [33, '10 ธ.ค. 69'], [110, '220'], [170, 'รถบริษัท'], [240, 'โกดังลูกค้า']);
  put(250, 8.6, [31, 'ผู้รับทราบ'], [239, 'วันที\u0000']);
  put(230, 10, [29, 'ใบสั\u0000งผลิต']);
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
  // คิดกรอบจากสีหน้า/หลัง + ลักษณะการพิมพ์: 4/0 = 1 กรอบ, 4/4 (ไม่ระบุ = กลับนอก) = กรอบหน้า + กรอบหลัง · เพลทสีละ 1 แผ่น
  assert.deepStrictEqual(Array.from(plt.items, x => [x.name, x.target, x.plates]), [['ยก 1 · ปก · กรอบหน้า', 1, 4], ['ยก 2 · เนื้อใน · กรอบหน้า', 1, 4], ['ยก 2 · เนื้อใน · กรอบหลัง', 1, 4]]);
  assert.strictEqual(plt.targetQty, 3);
  assert.ok(/เพลท 12 แผ่น/.test(plt.detail), plt.detail);
  // ลักษณะการพิมพ์แต่ละแบบ
  const fr = (fb, st) => Array.from(ctx.plateFrames(fb, st), f => f.label + ':' + f.plates).join(',');
  assert.strictEqual(fr('4/0', 'พิมพ์หน้าเดียว'), 'กรอบหน้า:4');
  assert.strictEqual(fr('4/4', 'กลับในตัว–ซ้าย-ขวา'), 'กรอบเดียว กลับใน (หน้า+หลัง):4');
  assert.strictEqual(fr('4/1', 'กลับตีลังกา'), 'กรอบเดียว กลับใน (หน้า+หลัง):4');
  assert.strictEqual(fr('4/1', 'กลับนอก'), 'กรอบหน้า:4,กรอบหลัง:1');
  assert.strictEqual(fr('4+1/2', 'กลับนอก'), 'กรอบหน้า:5,กรอบหลัง:2');
  assert.strictEqual(fr('4/4', 'ดิจิทัล'), '');
  assert.strictEqual(ctx.plateColorNames(5), 'C · M · Y · K + สีพิเศษ 1 สี');
  // กฎกรอบตามที่โรงงานกำหนด (ต่อ 1 ยก): กลับนอก 2 · กลับในตัว 1 · หน้าเดียว 1 · ตีลังกา 1 · เพอร์เฟคติ้ง 2 · แผ่นเพลท = จำนวนสี
  const tot = (parts) => { const it = ctx.plateItemsFrom(parts); return [it.length, it.reduce((a, x) => a + x.target, 0), it.reduce((a, x) => a + x.plates, 0)]; };
  assert.deepStrictEqual(tot([{ name: 'ยก 1-2 · เนื้อใน', fb: '4/4', style: 'กลับนอก' }]), [4, 4, 16]); // 2 ยก 4 กรอบ
  assert.deepStrictEqual(tot([{ name: 'ยก 1-2 · เนื้อใน', fb: '1/1', style: 'กลับนอก' }]), [4, 4, 4]);
  assert.deepStrictEqual(tot([{ name: 'ยก 1 · ปก', fb: '4/4', style: 'กลับนอก' }]), [2, 2, 8]);
  assert.deepStrictEqual(tot([{ name: 'ยก 1 · ปก', fb: '4/4', style: 'กลับในตัว' }]), [1, 1, 4]);
  assert.deepStrictEqual(tot([{ name: 'ยก 1 · ปก', fb: '4/0', style: 'พิมพ์หน้าเดียว' }]), [1, 1, 4]);
  assert.deepStrictEqual(tot([{ name: 'ยก 1 · ปก', fb: '4/4', style: 'กลับตีลังกา' }]), [1, 1, 4]);
  assert.deepStrictEqual(tot([{ name: 'ยก 3-5 · เนื้อใน', fb: '1/1', style: 'กลับนอก (เพอร์เฟคติ้ง)' }]), [6, 6, 6]);
  assert.deepStrictEqual(Array.from(ctx.plateItemsFrom([{ name: 'ยก 1-2 · เนื้อใน', fb: '2/2', style: 'กลับนอก' }]), x => x.name),
    ['ยก 1 · เนื้อใน · กรอบหน้า', 'ยก 1 · เนื้อใน · กรอบหลัง', 'ยก 2 · เนื้อใน · กรอบหน้า', 'ยก 2 · เนื้อใน · กรอบหลัง']);
  assert.deepStrictEqual(Array.from(ctx.sigList('1–3,5')), ['1', '2', '3', '5']);
  assert.strictEqual(ctx.sigCount('ยก 1-2 · เนื้อใน'), 2); assert.strictEqual(ctx.sigCount('ยก 3 · ปก'), 1);
  assert.strictEqual(prn.targetSigs, 2); assert.strictEqual(prn.targetQty, 1650); assert.strictEqual(prn.wasteAllow, 230);
  assert.deepStrictEqual(Array.from(prn.items, x => [x.name, x.sheets, x.after, x.allow, x.target]), [['ยก 1 · ปก', 500, 100, 150, 600], ['ยก 2 · เนื้อใน', 1000, 50, 80, 1050]]);
  assert.ok(plt.seq < prn.seq);
  // ทุกงานจบที่จัดส่ง + รายการจัดส่งจากใบสั่ง
  const dlv = r.steps[r.steps.length - 1];
  assert.strictEqual(dlv.dept, 'DLV');
  assert.deepStrictEqual(Array.from(dlv.items, x => [x.name, x.target, x.info]), [['ส่ง 10/12/2569 · รถบริษัท', 220, 'โกดังลูกค้า']]);
  assert.ok(!r.steps.some(s => s.dept === 'PCK' && /จัดส่ง/.test(s.detail)));
  assert.ok(r.steps.some(s => s.dept === 'GRA') && r.steps.some(s => s.dept === 'QC'));
  // ใบสั่งทั่วไป (ไม่ใช่ตาราง ERP) ต้องไม่ถูกตรวจจับผิด
  assert.ok(!ctx.isErpOrder([ctx.buildLines([{ s: 'ใบสั่งงาน เลขที่ J-1', x: 10, y: 700, w: 100, h: 12 }])]));
});

t('มอนิเตอร์ PPC: แผนกไหนกำลังทำอะไร / งานรอ / ยอดวันนี้', () => {
  const u = api('login', 'somchai', 'pass1').token;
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

t('ขั้นตอนหลังจัดซื้อ/สั่งกระดาษ เริ่มได้เลยไม่ต้องรอ', () => {
  const j = api('saveJob', tok, { jobNo: 'J-PUR', jobName: 'ทดสอบไม่ต้องรอ' }, [{ seq: 1, dept: 'PUR', reams: 5 }, { seq: 2, dept: 'GRA' }, { seq: 3, dept: 'PRN', targetQty: 100 }]);
  const st = api('getJob', tok, j.jobId).steps, by = Object.fromEntries(st.map(s => [s.dept, s]));
  assert.strictEqual(by.PUR.stage, 'ready');
  assert.strictEqual(by.GRA.stage, 'ready', 'กราฟฟิกเริ่มได้เลย');
  assert.strictEqual(by.PRN.stage, 'upcoming');
  assert.deepStrictEqual(Array.from(by.PRN.waitingFor), ['GRA'], 'พิมพ์รอเฉพาะกราฟฟิก ไม่รอจัดซื้อ');
  api('deleteJob', tok, j.jobId);
});

t('วันที่ผลิตของขั้นตอน → ตรวจแผน/ใบงานรายวัน · ชม.งานแบ่งตามยอด · ติ๊กจบงาน', () => {
  const same = (x, y) => assert.deepStrictEqual(JSON.parse(JSON.stringify(x)), y);
  const j = api('saveJob', tok, { jobNo: 'J-PDATE', jobName: 'ทดสอบวันผลิต' }, [
    { seq: 1, dept: 'GRA', planStart: '2026-12-10', planEnd: '2026-12-08', planHrs: 4 },
    { seq: 2, dept: 'PRN', subtype: 'พิมพ์ SM', planStart: '2026-12-11', planHrs: 6, items: [{ name: 'ยก 1', target: 100 }, { name: 'ยก 2', target: 200 }] },
    { seq: 3, dept: 'CUT', planStart: 'xx', planHrs: -2 }], { noDelivery: true });
  const st = api('getJob', tok, j.jobId).steps;
  const gra = st.find(s => s.dept === 'GRA'), prn = st.find(s => s.dept === 'PRN'), cut = st.find(s => s.dept === 'CUT');
  same([gra.planStart, gra.planEnd, gra.planHrs], ['2026-12-08', '2026-12-10', 4], 'วันจบก่อนวันเริ่ม = สลับ');
  same([prn.planStart, prn.planEnd, cut.planStart, cut.planHrs], ['2026-12-11', '', '', 0]);
  const rows = api('planCheck', tok, '').rows.filter(r => r.j === 'J-PDATE');
  same(rows.filter(r => r.d === 'PRN').map(r => [r.nm, r.si, r.ei, r.h]), [['ยก 1', '2026-12-11', '2026-12-11', 2], ['ยก 2', '2026-12-11', '2026-12-11', 4]]);
  same(rows.filter(r => r.d === 'GRA').map(r => [r.si, r.ei, r.h]), [['2026-12-08', '2026-12-10', 4]]);
  assert.strictEqual(rows.find(r => r.d === 'CUT').si, '', 'ไม่ระบุวัน');
  // ติ๊กจบงาน / เอาติ๊กออก
  api('completeStep', tok, gra.stepId);
  assert.strictEqual(api('getJob', tok, j.jobId).steps.find(s => s.dept === 'GRA').stage, 'done');
  assert.strictEqual(api('getJob', tok, j.jobId).steps.find(s => s.dept === 'PRN').stage, 'ready');
  api('reopenStep', tok, gra.stepId);
  assert.strictEqual(api('getJob', tok, j.jobId).steps.find(s => s.dept === 'GRA').stage, 'in_progress');
  // แก้งานโดยไม่ส่งวันที่ = ล้างวัน (ฟอร์มส่งทุกฟิลด์เสมอ) · ส่งวันเดิม = คงไว้
  const st2 = api('getJob', tok, j.jobId).steps.map(s => Object.assign({}, s));
  api('saveJob', tok, Object.assign({}, api('getJob', tok, j.jobId), { jobId: j.jobId }), st2, { noDelivery: true });
  assert.strictEqual(api('getJob', tok, j.jobId).steps.find(s => s.dept === 'PRN').planStart, '2026-12-11');
});

t('ความปลอดภัย: ตั้งรหัสใหม่ = ออกจากระบบเครื่องอื่น · เตือนบัญชีรหัสเริ่มต้น · ซ่อนข้อมูลภายในจากพนักงาน · กันสคริปต์ในรหัสพนักงาน', () => {
  api('register', { username: 'sectest', password: 'pass9', displayName: 'ทดสอบ', dept: 'PRN' });
  api('updateUser', tok, 'sectest', { status: 'approved' });
  const t1 = api('login', 'sectest', 'pass9').token, t2 = api('login', 'sectest', 'pass9').token;
  api('changePassword', t1, 'pass9', 'pass10');
  assert.ok(api('bootstrap', t1).user, 'เครื่องที่เปลี่ยนรหัสยังใช้ได้');
  assert.throws(() => api('bootstrap', t2), /SESSION_EXPIRED/, 'เครื่องอื่นต้องเข้าใหม่');
  api('updateUser', tok, 'sectest', { resetPassword: '1234' });
  assert.throws(() => api('bootstrap', t1), /SESSION_EXPIRED/, 'PPC ตั้งรหัสใหม่ = ออกทุกเครื่อง');
  assert.ok(api('bootstrap', tok).user, 'PPC เองไม่หลุด');
  const b = api('bootstrap', tok);
  assert.ok(b.weakUsers.indexOf('sectest') >= 0, 'เตือนบัญชีรหัส 1234');
  const u = api('login', 'sectest', '1234').token;
  assert.strictEqual(api('bootstrap', u).weakUsers.length, 0, 'พนักงานไม่เห็นรายชื่อ');
  api('saveStaff', u, { empId: "x');alert(1)//", name: 'ทดสอบ <b>' });
  assert.ok(api('deptInfo', u).staff.some(p => p.empId === 'x);alert(1)//'), 'ตัดเครื่องหมายอันตรายออกจากรหัสพนักงาน');
  api('deleteUser', tok, 'sectest');
});

t('แผนกตัดรอกระดาษจากจัดซื้อ + เพลท (นับเป็นงานเดียว) · แผนกอื่นเห็นสถานะกระดาษ แดง/ส้ม/เขียว', () => {
  const j = api('saveJob', tok, { jobNo: 'J-PAPER', jobName: 'ทดสอบกระดาษ' }, [{ seq: 1, dept: 'PUR', targetQty: 10 }, { seq: 1, dept: 'PLT' },
    { seq: 2, dept: 'CUT', subtype: 'ตัดกระดาษเข้าเครื่อง' }, { seq: 2, dept: 'PRN', targetQty: 100 }, { seq: 5, dept: 'CUT', subtype: 'ตัดปลิวงานสำเร็จ' }], { noDelivery: true });
  const get = () => api('getJob', tok, j.jobId).steps;
  const cut = st => st.filter(s => s.dept === 'CUT'), prn = st => st.find(s => s.dept === 'PRN');
  let st = get();
  assert.deepStrictEqual(Array.from(cut(st)[0].waitingFor).sort(), ['PLT', 'PUR'], 'ตัดรอทั้งจัดซื้อและเพลท');
  assert.strictEqual(prn(st).paper.st, 'none');
  assert.strictEqual(st.find(s => s.dept === 'PUR').paper, null);
  // งานที่จะเข้ามาของแผนกตัด: งานเดียวกัน = 1 รายการ
  assert.strictEqual(api('deptQueue', tok, 'CUT').filter(x => x.job.jobId === j.jobId).length, 1);
  assert.strictEqual(api('overview', tok).CUT.upcoming, api('deptQueue', tok, 'CUT').filter(x => x.step.stage === 'upcoming').length);
  api('logProduction', tok, st.find(s => s.dept === 'PLT').stepId, { complete: true });
  st = get();
  assert.strictEqual(prn(st).stage, 'ready', 'พิมพ์เริ่มได้เลยไม่ต้องรอกระดาษ');
  assert.strictEqual(cut(st)[0].stage, 'upcoming'); assert.deepStrictEqual(Array.from(cut(st)[0].waitingFor), ['PUR']);
  api('logProduction', tok, st.find(s => s.dept === 'PUR').stepId, { good: 4 });
  st = get();
  assert.deepStrictEqual([prn(st).paper.st, prn(st).paper.got, prn(st).paper.need, cut(st)[0].stage], ['part', 4, 10, 'upcoming']);
  api('logProduction', tok, st.find(s => s.dept === 'PUR').stepId, { good: 6, complete: true });
  st = get();
  assert.deepStrictEqual([prn(st).paper.st, cut(st)[0].stage, cut(st)[0].paper.st], ['ok', 'ready', 'ok']);
  // ตั้งค่าแผนก: ปิด "รอกระดาษ" ของแผนกตัด → งานใหม่ตัดไม่ต้องรอจัดซื้อ
  const d = api('deptInfo', tok, 'CUT').dept;
  assert.strictEqual(d.waitPaper, true);
  api('saveDepartment', tok, Object.assign({}, d, { waitPaper: false }), false);
  const j2 = api('saveJob', tok, { jobNo: 'J-PAPER2', jobName: 'ทดสอบกระดาษ 2' }, [{ seq: 1, dept: 'PUR', targetQty: 5 }, { seq: 2, dept: 'CUT' }], { noDelivery: true });
  assert.strictEqual(api('getJob', tok, j2.jobId).steps.find(s => s.dept === 'CUT').stage, 'ready');
  api('saveDepartment', tok, Object.assign({}, d, { waitPaper: true }), false);
  assert.strictEqual(api('getJob', tok, j2.jobId).steps.find(s => s.dept === 'CUT').stage, 'upcoming');
  api('deleteJob', tok, j.jobId); api('deleteJob', tok, j2.jobId);
});

t('มอนิเตอร์แผนก: พนักงานเห็นเฉพาะแผนกตัวเอง + ยอดรายชั่วโมง/รายเครื่อง/รายคน/ความเคลื่อนไหว', () => {
  const u = api('login', 'somchai', 'pass1').token;
  const r = api('monitor', u, 'FLD'); // ขอแผนกอื่น -> ได้แผนกตัวเอง
  assert.strictEqual(r.depts.length, 1); assert.strictEqual(r.depts[0].dept, 'PRN');
  assert.strictEqual(r.planning, undefined);
  const d = r.depts[0];
  assert.strictEqual(d.hourly.length, 24);
  const hourSum = d.hourly.reduce((a, x) => a + x.good, 0);
  assert.strictEqual(hourSum, d.today.good);
  const machSum = Object.values(d.byMachine).reduce((a, x) => a + x.good, 0);
  assert.strictEqual(machSum, d.today.good);
  assert.ok(d.byUser.length >= 1 && d.byUser.every(x => x.name));
  assert.ok(d.feed.length >= 1 && d.feed.length <= 15);
  assert.ok(d.feed.every((f, i) => i === 0 || f.at <= d.feed[i - 1].at), 'ใหม่สุดอยู่บน');
  assert.ok(d.feed.some(f => f.action === 'output' && f.jobNo));
  // admin เลือกแผนกได้ / แผนกที่ไม่มีอยู่ -> error
  assert.strictEqual(api('monitor', tok, 'FLD').depts[0].dept, 'FLD');
  assert.throws(() => api('monitor', tok, 'NOPE'), /ไม่พบแผนก/);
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
t('เครื่องจักร & พนักงาน: ข้อมูลมาตรฐาน + นำเข้าจากชีตแผนผลิต', () => {
  const st = new ctx.LocalStore('fac_');
  const core = ctx.createCore(st);
  core._setup();
  const tk = core.login('admin', 'admin1234').token;
  // ติดตั้งใหม่: มีเครื่องจักรมาตรฐานทันที + แผนกตามโรงงาน
  let f = core.factory(tk);
  assert.ok(f.machines.length >= 50, 'machines ' + f.machines.length);
  const prn = f.departments.find(d => d.code === 'PRN');
  assert.strictEqual(prn.subtypes, 'พิมพ์ CD,พิมพ์ SM,พิมพ์ ZP1,พิมพ์ ZP2,พิมพ์ Komori');
  assert.strictEqual(prn.headcount, 22);
  assert.strictEqual(f.machines.find(m => m.machine === 'พิมพ์ Komori').rate, 12000);
  assert.ok(f.departments.find(d => d.code === 'HND') && f.departments.find(d => d.code === 'SUP'));
  assert.throws(() => core.importFactory(tk, 'x'), /โหมดทดลอง/);
  // จำลองชีตแผนผลิต (ข้อมูลสมมติ)
  const tabs = {
    'ตั้งค่าเครื่อง': [['ตั้งค่าเครื่อง'], ['กรอกช่องสีเหลือง'],
      ['ขั้นตอน / เครื่อง', 'แผนก', 'OT สูงสุด (ชม./วัน)\nว่าง = ตามกะแผนก', 'ทำวันอาทิตย์ ✓', 'PM จันทร์เช้า ✓', 'เครื่องทดแทน (ย้ายงานไปได้)', 'วันหยุด (อัตโนมัติ)', 'ชม. PM', 'กำลัง ชม./วัน ปกติ'],
      ['สั่งกระดาษ', 'PPC', '', '', '', '', '0000001', '0.0', '14.5'],
      ['ทำ Block นูน', 'PPC', '', '', '', '', '0000001', '0.0', '14.5'],
      ['พิมพ์ A1', 'พิมพ์', '', '', '✓', 'พิมพ์ A2', '0000001', '1.5', '22.5'],
      ['พิมพ์ A2', 'พิมพ์', '', '', '✓', 'พิมพ์ A1', '0000001', '1.5', '22.5'],
      ['เครื่องเคลือบใหม่', 'เคลือบ', '', '', '', '', '0000001', '0.0', '22.5'],
      ['เครื่องทดลอง X', 'แผนกทดลอง', '', '', '', '', '0000001', '0.0', '8'], []],
    'กระบวนการผลิต': [['กระบวนการผลิต'], [], [],
      ['รหัส', 'แผนก', 'ขั้นตอน / เครื่อง', 'หน่วยนับ', 'วิธีคำนวณ', 'ค่ามาตรฐาน', 'เวลาตั้งเครื่อง (ชม.)', 'เวลาเผื่อ (ชม.)', 'ระยะเวลาต่ำสุด (วัน)', 'คนขั้นต่ำ (คน)', 'ค่าเฉพาะขั้นตอน', 'ชม. ต่อ 1 หน่วย (อัตโนมัติ)', 'สถานะข้อมูล (อัตโนมัติ)', 'หมายเหตุ'],
      ['P01', 'พิมพ์', 'พิมพ์ A1', 'ใบพิมพ์', 'หน่วย/ชม.', '9,000.', '0.5', '', '', '2', '', '', '', 'ทดสอบ'],
      ['P99', 'พิมพ์', 'พิมพ์ (ไม่ใช่เครื่อง)', 'ใบพิมพ์', 'หน่วย/ชม.', '1.', '', '', '', '', '', '', '', '(ไม่ใช่ขั้นตอนแยก)']],
    'กำลังคน': [['กำลังคน'], ['ฝ่าย', 'แผนก', 'คนในแผนก'], ['ฝ่ายพิมพ์', 'พิมพ์', '3'], ['', 'ผสมสี', '1'], ['ฝ่ายหลังพิมพ์', 'เคลือบ', '1'], ['', 'รวม', '5']],
    'เช็คชื่อรายวัน': [['เช็คชื่อรายวัน'], ['สรุปเดือน'], [],
      ['รหัส', 'ชื่อ - นามสกุล', 'แผนก ▼', 'กลุ่มย่อย', 'ฝ่าย', 'กะ ▼', '1'],
      ['E001', 'พนักงาน หนึ่ง', 'พิมพ์', '', 'ฝ่ายพิมพ์', 'เช้า', 'ข'],
      ['E002', 'พนักงาน สอง', 'พิมพ์', '', 'ฝ่ายพิมพ์', 'เช้า', ''],
      ['E003', 'พนักงาน สาม', 'เคลือบ', '', 'ฝ่ายหลังพิมพ์', 'ดึก', ''],
      ['E004', 'พนักงาน สี่', 'ผสมสี', '', 'ฝ่ายพิมพ์', 'เช้า', ''], ['', '', '', '', '', '', '']]
  };
  const read = [];
  st.readExternal = (id, tab) => { read.push(id); return tabs[tab] || null; };
  core.saveStaff(tk, { empId: 'OLD1', name: 'คนเก่า ลาออก', dept: 'PRN' });
  assert.throws(() => core.importFactory(tk, 'https://example.com/abc'), /ไม่ถูกต้อง/);
  f = core.importFactory(tk, 'https://docs.google.com/spreadsheets/d/TESTSHEET_abcdefghijklmnop/edit#gid=1');
  assert.strictEqual(read[0], 'TESTSHEET_abcdefghijklmnop');
  assert.strictEqual(f.source, 'TESTSHEET_abcdefghijklmnop');
  assert.deepStrictEqual([...f.machines.map(m => m.machine + '@' + m.dept)], ['สั่งกระดาษ@PUR', 'ทำ Block นูน@BLK', 'พิมพ์ A1@PRN', 'พิมพ์ A2@PRN', 'เครื่องเคลือบใหม่@LAM', 'เครื่องทดลอง X@D01']);
  const a1 = f.machines.find(m => m.machine === 'พิมพ์ A1');
  assert.deepStrictEqual([a1.rate, a1.minPeople, a1.pmHrs, a1.hrsPerDay, a1.substitutes, a1.pcode], [9000, 2, 1.5, 22.5, 'พิมพ์ A2', 'P01']);
  const D = c => f.departments.find(d => d.code === c);
  assert.strictEqual(D('PRN').subtypes, 'พิมพ์ A1,พิมพ์ A2');
  assert.deepStrictEqual([D('PRN').headcount, D('PRN').division, D('LAM').headcount], [3, 'ฝ่ายพิมพ์', 1]);
  assert.strictEqual(D('D01').name, 'แผนกทดลอง');
  assert.strictEqual(f.staff.filter(p => p.active).length, 4);
  assert.strictEqual(f.staff.find(p => p.empId === 'E003').dept, 'LAM');
  assert.strictEqual(f.staff.find(p => p.empId === 'E004').dept, 'MIX');
  assert.strictEqual(f.staff.find(p => p.empId === 'OLD1').active, false);
  assert.ok(/พนักงาน 4 คน/.test(f.message) && /แผนกทดลอง/.test(f.message), f.message);
  // นำเข้าซ้ำ: ไม่เกิดข้อมูลซ้ำ
  f = core.importFactory(tk, '');
  assert.strictEqual(f.machines.length, 6); assert.strictEqual(f.staff.length, 5);
  assert.deepStrictEqual([D('PUR').subtypes, f.departments.find(d => d.code === 'BLK').subtypes], ['สั่งกระดาษ', 'ทำ Block นูน']);
  // มอนิเตอร์/บูต: จำนวนคนต่อแผนก, แผนกสนับสนุนไม่ขึ้นมอนิเตอร์
  assert.strictEqual(core.bootstrap(tk).staffCount.PRN, 2);
  const mon = core.monitor(tk);
  assert.strictEqual(mon.depts.find(r => r.dept === 'PRN').staff, 2);
  assert.ok(!mon.depts.some(r => r.dept === 'MIX'));
  // ระบบเดิม: ใช้ข้อมูลมาตรฐานกลับคืน (รายชื่อพนักงานไม่ถูกลบ)
  f = core.applyFactoryDefaults(tk);
  assert.strictEqual(f.departments.find(d => d.code === 'PRN').subtypes.split(',').length, 5);
  assert.strictEqual(f.staff.length, 5);
  core.deleteStaff(tk, 'OLD1');
  assert.strictEqual(core.factory(tk).staff.length, 4);
  core.register({ username: 'user01', password: 'pass1', displayName: 'U', dept: 'PRN' });
  core.updateUser(tk, 'user01', { status: 'approved' });
  assert.throws(() => core.factory(core.login('user01', 'pass1').token), /ผู้ดูแล/);
});
t('ระบบรุ่น 2 (สั่งกระดาษ/ทำบล็อกรวมกัน + นำเข้าจากชีตแล้ว) -> แยกแผนกทำบล็อก', () => {
  const st = new ctx.LocalStore('mig2_');
  const core = ctx.createCore(st);
  core._setup();
  // จำลองสถานะรุ่น 2: PUR รวมบล็อก, เครื่องบล็อกอยู่ใต้ PUR, เคยนำเข้าจากชีต
  st.update('Departments', 'code', 'PUR', { name: 'สั่งกระดาษ / ทำบล็อก (PPC)', subtypes: 'สั่งกระดาษ,ทำ Block ไดคัท,ทำ Block K,ทำ Block นูน', keywords: 'กระดาษ,รีม,สั่งซื้อ,บล็อก,block' });
  st.remove('Departments', 'code', 'BLK');
  st.read('Machines').forEach(m => { if (/Block/.test(m.machine)) m.dept = 'PUR'; });
  st.update('Settings', 'key', 'factoryVersion', { value: '2' });
  st.insert('Settings', { key: 'factorySheetId', value: 'SHEETID_abcdefghijklmnopqrst' });
  const tk = core.login('admin', 'admin1234').token;
  const f = core.factory(tk);
  const D = c => f.departments.find(d => d.code === c);
  assert.deepStrictEqual([D('PUR').name, D('PUR').subtypes, D('PUR').keywords], ['จัดซื้อ / สั่งกระดาษ', 'สั่งกระดาษ', 'กระดาษ,รีม,สั่งซื้อ']);
  assert.strictEqual(D('BLK').subtypes, 'ทำ Block ไดคัท,ทำ Block K,ทำ Block นูน');
  assert.ok(f.machines.filter(m => /Block/.test(m.machine)).every(m => m.dept === 'BLK'));
});
t('ระบบเดิม (ค่ารุ่นเก่า) อัปเกรดชื่อเครื่องตามไฟล์โรงงาน + เพิ่มแผนก/เครื่องที่ยังไม่มี อัตโนมัติ', () => {
  const st = new ctx.LocalStore('mig_');
  // จำลองข้อมูลแผนกรุ่นเก่า: PRN มีเครื่องที่ผู้ใช้เพิ่มเอง, เคลือบถูกเปลี่ยนชื่อเอง
  const OLD = ctx.OLD_DEFAULT_DEPARTMENTS;
  st.insert('Departments', { code: 'PPC', name: 'PPC วางแผน/ติดตาม', order: 1, kind: 'plan', active: 'TRUE' });
  Object.keys(OLD).forEach(c => st.insert('Departments', Object.assign({ code: c, kind: c === 'PRN' ? 'print' : 'general', unit: 'แผ่น', color: '#333', active: 'TRUE' },
    Object.fromEntries(Object.entries(OLD[c]).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v])))));
  st.update('Departments', 'code', 'PRN', { subtypes: OLD.PRN.subtypes + ',เครื่องพิเศษ X' });
  st.update('Departments', 'code', 'LAM', { name: 'เคลือบ (ชื่อที่ตั้งเอง)' });
  const core = ctx.createCore(st);
  core._setup();
  const tk = core.login('admin', 'admin1234').token;
  const b = core.bootstrap(tk);
  const D = c => b.departments.find(d => d.code === c);
  assert.strictEqual(D('PRN').subtypes, 'พิมพ์ CD,พิมพ์ SM,พิมพ์ ZP1,พิมพ์ ZP2,พิมพ์ Komori,เครื่องพิเศษ X');
  assert.strictEqual(D('CUT').subtypes, 'ตัดกระดาษเข้าเครื่อง,ตัดก่อนพับ,ตัดปลิวงานสำเร็จ');
  assert.strictEqual(D('LAM').subtypes, 'เคลือบ PVC,เคลือบ Waterbase');
  assert.strictEqual(D('LAM').name, 'เคลือบ (ชื่อที่ตั้งเอง)');
  assert.deepStrictEqual([D('GRA').name, D('ODM').name, D('DIE').name, D('PCK').name, D('QC').name], ['กราฟฟิก', 'ออนดีมานด์', 'ไดคัท-ปั๊ม', 'แพ็คกิ้ง', 'คุณภาพ (QC)']);
  ['HND', 'SUP', 'DLV', 'MIX', 'STO', 'BLK'].forEach(c => assert.ok(D(c), 'missing ' + c));
  // จัดซื้อ/สั่งกระดาษ แยกจาก ทำบล็อก
  assert.deepStrictEqual([D('PUR').name, D('PUR').subtypes, D('BLK').name, D('BLK').subtypes], ['จัดซื้อ / สั่งกระดาษ', 'สั่งกระดาษ', 'ทำบล็อก', 'ทำ Block ไดคัท,ทำ Block K,ทำ Block นูน']);
  assert.strictEqual(D('PUR').keywords, 'กระดาษ,รีม,สั่งซื้อ');
  assert.ok(D('HND').subtypes.includes('ทำมือ: แพ็คโหล'));
  assert.strictEqual(D('PRN').headcount, 22);
  // ทุกเครื่องในไฟล์มีครบ
  const f = core.factory(tk);
  assert.strictEqual(f.machines.length, ctx.DEFAULT_MACHINES.length);
  ctx.DEFAULT_MACHINES.forEach(m => assert.ok(D(m[1]).subtypes.split(',').includes(m[0]), m[0]));
  // รันซ้ำไม่เปลี่ยนอะไร (ทำครั้งเดียวต่อรุ่น)
  core.saveDepartments(tk, core.bootstrap(tk).departments.map(d => d.code === 'PRN' ? Object.assign({}, d, { subtypes: 'พิมพ์ CD' }) : d));
  assert.strictEqual(core.bootstrap(tk).departments.find(d => d.code === 'PRN').subtypes, 'พิมพ์ CD');
});
t('เลือกแผนกตอนเข้าสู่ระบบ + พนักงานแผนกจัดการรายชื่อคนในแผนกตัวเอง + ลงทะเบียนแผนกใหม่', () => {
  const st = new ctx.LocalStore('dl_');
  const core = ctx.createCore(st);
  core._setup();
  const tk = core.login('admin', 'admin1234', 'PRN').token; // admin เข้าได้ทุกแผนก
  const info = core.registerInfo();
  const prnI = info.departments.find(d => d.code === 'PRN');
  assert.ok(prnI.color && prnI.division !== undefined && prnI.kind === 'print');
  core.register({ username: 'printer1', password: 'pass1', displayName: 'ช่างพิมพ์', dept: 'PRN' });
  core.updateUser(tk, 'printer1', { status: 'approved' });
  assert.throws(() => core.login('printer1', 'pass1', 'FLD'), /บัญชีนี้อยู่แผนก/);
  const u = core.login('printer1', 'pass1', 'PRN').token;
  assert.ok(core.login('printer1', 'pass1').token); // ไม่เลือกแผนก (รุ่นเก่า) ยังได้
  // ข้อมูลทีม: เห็นเฉพาะแผนกตัวเอง แม้ขอแผนกอื่น
  let di = core.deptInfo(u, 'FLD');
  assert.strictEqual(di.dept.code, 'PRN');
  assert.ok(di.machines.length >= 5 && di.machines.every(m => m.dept === 'PRN'));
  // เพิ่มพนักงาน: บังคับเป็นแผนกตัวเอง
  let list = core.saveStaff(u, { name: 'พนักงานทดสอบ ก', dept: 'FLD', shift: 'เช้า' });
  assert.ok(list.every(x => x.dept === 'PRN'));
  const me = list.find(x => x.name === 'พนักงานทดสอบ ก');
  assert.ok(me && me.dept === 'PRN');
  // แก้คนแผนกอื่นไม่ได้ / ลบไม่ได้
  core.saveStaff(tk, { empId: 'E900', name: 'คนแผนกพับ', dept: 'FLD' });
  assert.throws(() => core.saveStaff(u, { origId: 'E900', empId: 'E900', name: 'แก้', dept: 'PRN' }), /แผนกตัวเอง/);
  assert.throws(() => core.saveStaff(u, { empId: 'E900', name: 'ซ้ำ' }), /มีอยู่แล้ว/);
  assert.throws(() => core.deleteStaff(u, me.empId), /ผู้ดูแล/);
  core.saveStaff(u, { origId: me.empId, empId: 'E777', name: 'พนักงานทดสอบ ก', group: 'ช่างพิมพ์' });
  assert.strictEqual(core.deptInfo(u).staff.find(x => x.empId === 'E777').group, 'ช่างพิมพ์');
  // ดึงงานเข้าผลิตพร้อมระบุผู้ทำ + เครื่อง
  const j = core.saveJob(tk, { jobNo: 'T-DL', jobName: 'ทดสอบ', qty: 100 }, [{ dept: 'PRN', seq: 1, targetQty: 100 }]);
  const sid = j.steps[0].stepId;
  core.startStep(u, sid, { assignee: 'พนักงานทดสอบ ก, คนที่สอง', subtype: 'พิมพ์ ZP1' });
  const s = core.getJob(tk, j.jobId).steps[0];
  assert.deepStrictEqual([s.assignee, s.subtype, s.stage], ['พนักงานทดสอบ ก, คนที่สอง', 'พิมพ์ ZP1', 'in_progress']);
  // ลงทะเบียนแผนกใหม่ (admin)
  assert.throws(() => core.saveDepartment(u, { code: 'UV', name: 'ยูวี' }, true), /ผู้ดูแล/);
  assert.throws(() => core.saveDepartment(tk, { code: 'PRN', name: 'ซ้ำ' }, true), /มีอยู่แล้ว/);
  assert.throws(() => core.saveDepartment(tk, { code: 'u', name: 'x' }, true), /รหัสแผนก/);
  core.saveDepartment(tk, { code: 'uv', name: 'เคลือบยูวี', division: 'ฝ่ายหลังพิมพ์', subtypes: 'เครื่อง UV 1, เครื่อง UV 2', order: 9, color: '#0ea5e9' }, true);
  const uv = core.registerInfo().departments.find(d => d.code === 'UV');
  assert.ok(uv && uv.name === 'เคลือบยูวี' && uv.division === 'ฝ่ายหลังพิมพ์');
  assert.strictEqual(core.bootstrap(tk).departments.find(d => d.code === 'UV').subtypes, 'เครื่อง UV 1,เครื่อง UV 2');
  // หมวดงาน: ค่าเริ่มต้นของแผนกมาตรฐาน + เดาจากฝ่าย + ตั้งเองได้
  const ph = Object.fromEntries(core.bootstrap(tk).departments.map(d => [d.code, d.phase]));
  assert.deepStrictEqual([ph.GRA, ph.PLT, ph.PRN, ph.FLD, ph.BND, ph.SUP, ph.DLV], ['pre', 'pre', 'press', 'post', 'post', 'ship', 'ship']);
  assert.strictEqual(ph.UV, 'post');
  assert.strictEqual(info.departments.find(d => d.code === 'PRN').phase, 'press');
  core.saveDepartment(tk, { code: 'UV', name: 'เคลือบ UV', phase: 'ship', active: true });
  assert.strictEqual(core.bootstrap(tk).departments.find(d => d.code === 'UV').phase, 'ship');
  core.saveDepartment(tk, { code: 'UV2', name: 'ส่งเคลือบข้างนอก', division: 'ส่งจ้างภายนอก' }, true);
  assert.strictEqual(core.bootstrap(tk).departments.find(d => d.code === 'UV2').phase, 'ship');
  core.saveDepartment(tk, { code: 'UV2', name: 'ส่งเคลือบข้างนอก', active: false });
  core.saveDepartment(tk, { code: 'UV', name: 'เคลือบ UV', active: false });
  assert.ok(!core.registerInfo().departments.find(d => d.code === 'UV'));
});
t('นำเข้างาน + ขั้นตอนจากชีตแผนผลิต (งานผลิต + วางขั้นตอนผลิต) และอัปเดตซ้ำ', () => {
  const same = (a, b) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), b);
  const st = new ctx.LocalStore('planimp_');
  const core = ctx.createCore(st);
  core._setup();
  const tk = core.login('admin', 'admin1234').token;
  // แท็บ งานผลิต (แถว 1 = หัวตาราง, แถว 2 = คำอธิบาย)
  const jobsTab = [
    ['F', 'ชื่องาน', 'ลูกค้า', 'หมายเลขใบเสนอราคา', 'ยอดผลิต', 'ยอดขาย (ก่อน VAT)', 'วันออกใบสั่ง', 'กำหนดส่ง', 'สถานะ', 'เซลล์', 'เงื่อนไขวางบิล', 'วันที่วางบิล', 'ตำแหน่งเก็บ', 'ด่วน', 'NCR'],
    ['คำอธิบาย ▸ เลขที่ใบสั่งงาน', '', '', '', '', '', '', '', '', ''],
    ['P-1', 'หนังสือ ก', 'ลูกค้า ก', 'QT-1', '1,000', '', '01/12/2026', '20/12/2026', 'อนุมัติแล้ว — รอเข้าผลิต', 'เซลล์ ก', '', '', '', 'ด่วน'],
    ['P-2', 'ใบปลิว ข', 'ลูกค้า ข', '', '500', '', '01/12/2026', '10/12/2026', 'ผลิตเสร็จ — รอส่ง', ''],
    ['P-3', 'งานพัก', 'ลูกค้า ค', '', '100', '', '', '15/12/2026', '⏸ พักงาน (ถอดจากแผน)', ''],
    ['P-4', 'งานเก่า', 'ลูกค้า ง', '', '100', '', '', '01/11/2026', 'ปิดแล้ว (archive)', ''],
    ['PDF-1', 'จากใบสั่ง PDF', 'ลูกค้า จ', '', '100', '', '', '01/12/2026', 'กำลังผลิต', '']
  ];
  // แท็บ วางขั้นตอนผลิต: แถว 1 = ชื่อเครื่อง (เซลล์แรกของกลุ่ม), แถว 2 = หัวคอลัมน์
  const groups = [
    ['', ['เลขที่งาน', 'ชื่องาน', 'ลูกค้า', 'ยอดผลิต', 'วันออกใบสั่ง', 'กำหนดส่ง', 'เซลล์', 'ชิ้นส่วน ▼', 'เลขที่งาน (ชิ้นส่วน)', 'ใบพิมพ์ รวม', 'รวมชั่วโมง', 'รวมวัน', 'เตือน', 'เงื่อนไข / ลำดับ / ดูสี']],
    ['กระดาษ', ['ชนิดกระดาษ ▼', 'แกรม ▼', 'ปล่อยเข้าแผน ✓', '']],
    ['Proof + Mockup', ['จำนวนวัน (1-2)', 'วันที่ทำ', 'วัน', '']],
    ['สั่งกระดาษ', ['จำนวนวัน (1-2)', 'วันที่ทำ', 'วัน', '']],
    ['ตรวจเพลท', ['จำนวนกรอบ (ว่าง = อัตโนมัติ)', 'กรอบที่ใช้', 'ยอดเป้าหมาย', 'วันที่ทำ', 'ชม.']],
    ['ตัดกระดาษเข้าเครื่อง', ['', 'จำนวนรีม', 'ยอดเป้าหมาย', 'วันที่ทำ', 'ชม.']],
    ['พิมพ์ SM', ['หน้าพิมพ์ ▼', 'สีพิมพ์ ▼', 'ยกรวม', 'กรอบ', 'ชิ้นเพลท', 'ยอดเป้าหมาย', 'วันที่ทำ', 'ชม.']],
    ['เครื่องพับ 1', ['ประเภทพับ ▼', 'จำนวนยก', 'ยอดเป้าหมาย', 'วันที่ทำ', 'ชม.']],
    ['ไสกาวใหญ่', ['จำนวนเล่ม', 'ยอดเป้าหมาย', 'วันที่ทำ', 'ชม.']],
    ['แพ็คกิ้ง', ['ใช้ ✓', 'จำนวน (ถ้าไม่กรอก = ยอดผลิต)', 'หน่วย ▼', 'ยอดเป้าหมาย', 'วันที่ทำ', 'ชม.']]
  ];
  const h1 = [], h2 = [];
  groups.forEach(([g, cols]) => cols.forEach((c, i) => { h1.push(i === 0 ? g : ''); h2.push(c); }));
  h1[0] = '⛔ ห้าม Sort ชีตนี้';
  const row = o => h2.map((h, i) => { const hn = h.replace(/\s*▼$/, ''); for (const k in o) { const [g, c] = k.split('|'); if (hn === c && groupOf(i) === g) return o[k]; } return ''; });
  const gstart = []; let acc = 0; groups.forEach(([g, cols]) => { gstart.push([g, acc]); acc += cols.length; });
  function groupOf(i) { let g = ''; gstart.forEach(([n, s]) => { if (i >= s) g = n; }); return g || ''; }
  const base = (no, part, extra) => row(Object.assign({ '|เลขที่งาน': no, '|ชิ้นส่วน': part, 'กระดาษ|ชนิดกระดาษ': 'ปอนด์', 'กระดาษ|แกรม': '80', 'กระดาษ|ปล่อยเข้าแผน ✓': '✓',
    'Proof + Mockup|วัน': '1', 'สั่งกระดาษ|วัน': '1' }, extra));
  const planTab = [h1, h2,
    (base('P-1', 'เนื้อใน', { 'ตรวจเพลท|ยอดเป้าหมาย': '4', 'ตัดกระดาษเข้าเครื่อง|จำนวนรีม': '12', 'ตัดกระดาษเข้าเครื่อง|ยอดเป้าหมาย': '12',
      'พิมพ์ SM|หน้าพิมพ์': 'สองหน้า กลับนอก', 'พิมพ์ SM|สีพิมพ์': '1/1', 'พิมพ์ SM|ยกรวม': '2', 'พิมพ์ SM|ชิ้นเพลท': '4', 'พิมพ์ SM|ยอดเป้าหมาย': '6,000', 'พิมพ์ SM|วันที่ทำ': '05/12/2026',
      'เครื่องพับ 1|ประเภทพับ': 'พับ 4', 'เครื่องพับ 1|จำนวนยก': '2', 'เครื่องพับ 1|ยอดเป้าหมาย': '6000', 'ไสกาวใหญ่|ยอดเป้าหมาย': '1000', 'แพ็คกิ้ง|ใช้ ✓': '✓', 'แพ็คกิ้ง|หน่วย': 'เล่ม' })),
    (base('P-1', 'ปก', { 'ตรวจเพลท|ยอดเป้าหมาย': '1', 'พิมพ์ SM|สีพิมพ์': '4/0', 'พิมพ์ SM|ยกรวม': '1', 'พิมพ์ SM|ยอดเป้าหมาย': '600' })),
    (base('P-2', 'ใบปลิว', { 'พิมพ์ SM|สีพิมพ์': '4/4', 'พิมพ์ SM|ยกรวม': '1', 'พิมพ์ SM|ยอดเป้าหมาย': '300' })),
    (base('P-3', 'ชิ้นงาน', { 'พิมพ์ SM|ยอดเป้าหมาย': '50' }))
  ];
  st.insert('Jobs', { jobId: 'pdf1', jobNo: 'PDF-1', jobName: 'จากใบสั่ง PDF', status: 'active', createdBy: 'admin' });
  // แท็บ ตารางเวลา: แถว 1 = วันเริ่ม/วันเสร็จ, แถว 2 = ชื่อขั้นตอน, แถวตรงกับ วางขั้นตอนผลิต
  const ttSteps = ['ตรวจเพลท', 'พิมพ์ SM', 'เครื่องพับ 1'];
  const ttTab = [['', 'วันเริ่ม', '', '', 'วันเสร็จ', '', ''], ['เลขที่งาน', ...ttSteps, ...ttSteps],
    ['P-1 (1)', '', '05/12/2026', '', '', '06/12/2026', ''], ['P-1 (2)', '', '', '', '', '', ''], ['P-2 (1)', '', '', '', '', '', '']];
  planTab[2][h2.indexOf('ชม.', h2.indexOf('ยอดเป้าหมาย', h2.indexOf('ชิ้นเพลท')))] = '3:30';
  st.readExternal = (id, tab) => tab === 'งานผลิต' ? jobsTab : tab === 'วางขั้นตอนผลิต' ? planTab : tab === 'ตารางเวลา' ? ttTab : null;
  const r = core.importPlanJobs(tk, 'https://docs.google.com/spreadsheets/d/1z-AbcdefghijklmnopqrstuvwxyzABCDEFGH/edit');
  same([r.stats.added, r.stats.skipped], [3, 1]); // P-4 ปิดแล้วไม่ดึง, PDF-1 ไม่แตะ
  const J = no => st.read('Jobs').find(j => j.jobNo === no), S = no => core.getJob(tk, J(no).jobId).steps;
  const p1 = J('P-1');
  same([p1.status, p1.dueDate, p1.openDate, Number(p1.qty), Number(p1.priority)], ['active', '2026-12-20', '2026-12-01', 1000, 1]);
  assert.match(p1.paper, /เนื้อใน: ปอนด์ · 80 แกรม/);
  const s1 = S('P-1');
  same(s1.map(s => s.seq + s.dept), ['1GRA', '1PUR', '2PLT', '3CUT', '4PRN', '5FLD', '6BND', '7PCK', '8DLV']);
  const prn = s1.find(s => s.dept === 'PRN');
  same([prn.subtype, prn.targetQty, prn.targetSigs, prn.items.length, prn.items[0].name, prn.items[0].fb, prn.items[0].plates], ['พิมพ์ SM', 6600, 3, 2, 'ยก 1-2 · เนื้อใน', '1/1', 4]);
  same([prn.items[0].ps, prn.items[0].pe, prn.items[0].hrs, prn.items[0].plan, prn.items[1].ps || ''], ['2026-12-05', '2026-12-06', 3.5, '2026-12-05', '']);
  // ตรวจแผนรายแผนก: เฉพาะรายการที่มีวันในแผน + ตั้งภาษาแผนก
  const pc = core.planCheck(tk, 'PRN');
  same(pc.rows.map(r => [r.j, r.nm, r.si, r.ei, r.h]), [['P-1', 'ยก 1-2 · เนื้อใน', '2026-12-05', '2026-12-06', 3.5]]);
  assert.ok(pc.depts.some(d => d.code === 'PRN' && d.langs === 'th'));
  same([pc.rows[0].c, pc.rows[0].pt], ['ลูกค้า ก', 'เนื้อใน']); // ใบงานรายวัน: ลูกค้า + ชิ้นส่วน
  core.setDeptLangs(tk, 'PRN', 'my,th,xx');
  same(core.planCheck(tk, 'PRN').depts.find(d => d.code === 'PRN').langs, 'th,my');
  // ลิงก์ระบบเพลท (ปุ่ม "บันทึก / อัปเดตเพลท" ของแผนกเพลท)
  same(core.setPlateUrl(tk, 'http://PC-PLATE:8080/').plateUrl, 'http://PC-PLATE:8080/');
  same(core.setPlateUrl(tk, 'http://pc2:8080/').plateUrl, 'http://pc2:8080/');
  assert.throws(() => core.setPlateUrl(tk, 'javascript:alert(1)'), /http/);
  const pur = s1.find(s => s.dept === 'PUR');
  same([pur.unit, pur.reams, pur.items[0].target], ['รีม', 12, 12]);
  same(s1.filter(s => s.stage === 'ready').map(s => s.dept), ['GRA', 'PUR']);
  const pck = s1.find(s => s.dept === 'PCK');
  same([pck.unit, pck.targetQty], ['เล่ม', 1000]);
  // ผลิตเสร็จ-รอส่ง: ขั้นผลิตเสร็จหมด เหลือจัดส่ง
  const s2 = S('P-2');
  same(s2.map(s => s.dept + ':' + s.stage), ['GRA:done', 'PUR:done', 'PRN:done', 'DLV:ready']);
  assert.strictEqual(J('P-3').status, 'hold');
  assert.strictEqual(J('PDF-1').jobName, 'จากใบสั่ง PDF');
  // ดึงซ้ำ: ไม่ซ้ำ, งานที่ปิดในชีตถูกปิด, งานที่เริ่มผลิตแล้วไม่ถูกล้างขั้นตอน
  core.startStep(tk, s1.find(s => s.dept === 'GRA').stepId);
  jobsTab[2][7] = '22/12/2026'; jobsTab[4][8] = 'ส่งครบแล้ว';
  const r2 = core.importPlanJobs(tk, '1z-AbcdefghijklmnopqrstuvwxyzABCDEFGH');
  same([r2.stats.added, r2.stats.updated, r2.stats.closed], [0, 2, 1]);
  assert.strictEqual(st.read('Jobs').filter(j => j.jobNo === 'P-1').length, 1);
  assert.strictEqual(J('P-1').dueDate, '2026-12-22');
  assert.strictEqual(S('P-1').find(s => s.dept === 'GRA').stage, 'in_progress');
  assert.strictEqual(J('P-3').status, 'completed');
});

t('ฟีเจอร์ระบบแผนเดิม: วันหยุด · หยุดซ่อม · จัดคิวอัตโนมัติ · จำลองงาน · คืนแผนเดิม', () => {
  const same = (a, b) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), b);
  const st = new ctx.LocalStore('sched_');
  const core = ctx.createCore(st);
  core._setup();
  const tk = core.login('admin', 'admin1234').token;
  const dn = s => { const p = s.split('-'); return Math.round(Date.UTC(+p[0], p[1] - 1, +p[2]) / 864e5); };
  const iso = n => new Date(n * 864e5).toISOString().slice(0, 10);
  const wd = n => ((n + 4) % 7 + 7) % 7;
  const t0 = new Date(), today = dn(t0.getFullYear() + '-' + ('0' + (t0.getMonth() + 1)).slice(-2) + '-' + ('0' + t0.getDate()).slice(-2));
  let hol = {};
  const work = n => wd(n) !== 0 && !hol[iso(n)];
  const next = n => { while (!work(n)) n++; return n; };
  // วันหยุด: วันทำงานที่ 2 นับจากวันนี้
  const w1 = next(today), w2 = next(w1 + 1), w3 = next(w2 + 1);
  same(core.saveHolidays(tk, [{ date: iso(w2), name: 'หยุดทดสอบ' }, { date: 'xx' }, { date: iso(w2), name: 'ซ้ำ' }]), [{ date: iso(w2), name: 'หยุดทดสอบ' }]);
  hol[iso(w2)] = 1;
  assert.strictEqual(core.planCheck(tk, '').hol[iso(w2)], 'หยุดทดสอบ');
  assert.strictEqual(core.bootstrap(tk).holidays[iso(w2)], 'หยุดทดสอบ');
  // งาน: พิมพ์ CD 360,000 แผ่น = 45 ชม. + ตั้งเครื่อง 0.5 (22.5 ชม./วัน) → 3 วันทำงาน · พับ 1.5 ชม. หลังพิมพ์ + รอแห้ง 1 วัน
  const j = core.saveJob(tk, { jobNo: 'SC-1', jobName: 'จัดคิว', dueDate: iso(today + 3), qty: 1000 }, [
    { seq: 1, dept: 'PRN', subtype: 'พิมพ์ CD', targetQty: 360000 }, { seq: 2, dept: 'FLD', subtype: 'เครื่องพับ 1', targetQty: 12000 }]);
  let r = core.autoPlan(tk, { mode: 'empty' });
  let jr = r.jobs.find(x => x.jobId === j.jobId), prn = jr.steps.find(x => x.dept === 'PRN'), fld = jr.steps.find(x => x.dept === 'FLD'), dlv = jr.steps.find(x => x.dept === 'DLV');
  same([prn.ps, prn.pe, prn.h], [iso(w1), iso(next(w3 + 1)), 45.5]); // ข้ามวันหยุด w2 → w1, w3, w4
  const w4 = next(w3 + 1), dryEnd = next(w4 + 1);
  same([fld.ps, fld.pe, fld.h], [iso(next(dryEnd + 1)), iso(next(dryEnd + 1)), 1.5]);
  same(dlv.ps, iso(next(dn(fld.pe) + 1)));
  assert.ok(jr.late && jr.finish === dlv.pe);
  assert.ok(!core.getJob(tk, j.jobId).steps[0].planStart, 'preview ไม่บันทึก');
  // หยุดซ่อมเครื่องทั้งวันแรก → พิมพ์เริ่มวันถัดไป
  const u = core.login('admin', 'admin1234').token;
  assert.throws(() => core.dtSave(tk, { dept: 'PRN', machine: 'พิมพ์ CD', date: iso(w1) }), /ชั่วโมง/);
  const dt = core.dtSave(tk, { dept: 'PRN', machine: 'พิมพ์ CD', date: iso(w1), start: '08:00', end: '06:30', cause: 'ซ่อมลูกยาง' });
  same([dt.hrs, dt.date], [22.5, iso(w1)]);
  assert.strictEqual(core.planCheck(tk, '').dt['พิมพ์ CD'][iso(w1)], 22.5);
  r = core.autoPlan(tk, { mode: 'empty' });
  prn = r.jobs.find(x => x.jobId === j.jobId).steps.find(x => x.dept === 'PRN');
  assert.strictEqual(prn.ps, iso(w3));
  core.dtDelete(tk, dt.dtId);
  // บันทึกแผน → วันลงขั้นตอน + ตรวจแผนเห็นวัน · คืนแผนเดิมได้
  r = core.autoPlan(tk, { mode: 'empty', apply: true });
  assert.ok(r.applied >= 3);
  let s = core.getJob(tk, j.jobId).steps;
  same([s[0].planStart, s[0].planEnd, s[0].planHrs, s[0].planAuto], [iso(w1), iso(w4), 45.5, '1']);
  assert.ok(core.planCheck(tk, 'PRN').rows.some(x => x.j === 'SC-1' && x.si === iso(w1) && x.ei === iso(w4)));
  // รอบถัดไป (empty) ไม่แตะขั้นที่มีวันแล้ว · โหมด auto จัดใหม่ได้
  assert.strictEqual(core.autoPlan(tk, { mode: 'empty' }).jobs.find(x => x.jobId === j.jobId).steps.filter(x => x.plan).length, 0);
  assert.strictEqual(core.autoPlan(tk, { mode: 'auto' }).jobs.find(x => x.jobId === j.jobId).steps.filter(x => x.plan).length, 3);
  // จำลองงาน: งานใหม่ต่อคิวหลังงานเดิมที่จองเครื่องไว้
  // จำลองงาน (แบบระบบเดิม): ต่อท้ายคิวงานจริง · ชิ้นส่วนเดินคู่ขนาน · ไม่มีชม. = สมมุติ 1 วัน · เผื่อเวลา +N วัน
  const so = { name: 'ลองรับงาน', cust: 'ลูกค้า ข', qty: 1000, due: iso(today + 30), parts: [
    { part: 'ปก', steps: [{ dept: 'PRN', subtype: 'พิมพ์ CD', targetQty: 200000, ex: 2 }, { dept: 'FLD', subtype: 'เครื่องพับ 1' }] },
    { part: 'เนื้อใน', steps: [{ dept: 'CUT' }] }, { part: 'ว่าง', steps: [] }] };
  const sim = core.simulateJob(tk, so), w5 = next(w4 + 1), w6 = next(w5 + 1), w7 = next(w6 + 1);
  const sp = sim.parts[0].steps;
  same([sim.parts.length, sp[0].ps, sp[0].x0, sp[0].pe, sp[0].h], [2, iso(w4), iso(w5), iso(w7), 25.5]); // พิมพ์คิวหลังงานจริง (w1,w3 เต็ม · w4 ว่าง 22 ชม.) · +2 วันทำงาน
  same([sp[1].est, sp[1].days, sp[1].ps > sp[0].pe], [1, 1, true]);
  same([sim.parts[1].part, sim.parts[1].steps[0].ps, sim.ok, sim.nEst], ['เนื้อใน', iso(w1), true, 2]);
  assert.ok(sim.finish === sp[1].pe && sim.ship > sim.finish && !sim.impact);
  // แทรกคิว: งานจำลองได้กำลังเครื่องก่อน → เห็นงานจริงที่โดนเลื่อน
  const rush = core.simulateJob(tk, Object.assign({}, so, { rush: 1 }));
  same([rush.parts[0].steps[0].ps, rush.impact.jobs.map(x => x.jobNo)], [iso(w1), ['SC-1']]);
  assert.ok(rush.impact.steps.some(x => x.dept === 'PRN' && x.e1 > x.e0));
  assert.throws(() => core.simulateJob(tk, { parts: [{ steps: [] }] }), /ยังไม่มีขั้นตอน/);
  // บันทึก / เปิด / ลบ ผลจำลอง
  const sv = core.simSave(tk, 'ลองรับงาน A', so, sim);
  same(core.simList(tk).map(x => [x.name, x.info.finish]), [['ลองรับงาน A', sim.finish]]);
  same(core.simGet(tk, sv.simId).o.parts[0].part, 'ปก');
  core.simDelete(tk, sv.simId); same(core.simList(tk), []);
  // ลงแผนจริง → งานรอลงแผน + วันผลิตตามผลจำลอง (ชิ้นส่วนอยู่ในรายละเอียดขั้น)
  const cm = core.simCommit(tk, so, 'SIM-1'), cj = core.getJob(tk, cm.jobId);
  same([cj.status, cj.customer, cj.steps.map(x => x.dept), cj.steps[0].detail, cj.steps[0].planStart, cj.steps[0].planAuto], ['planning', 'ลูกค้า ข', ['PRN', 'FLD', 'CUT', 'DLV'], 'ปก', iso(w4), '1']);
  assert.throws(() => core.simCommit(tk, so, 'SIM-1'), /มีอยู่แล้ว/);
  assert.strictEqual(core.getJob(tk, j.jobId).steps.length, 3, 'จำลองไม่บันทึก');
  const und = core.autoPlanUndo(tk);
  assert.ok(und.restored >= 3);
  assert.strictEqual(core.getJob(tk, j.jobId).steps[0].planStart, '');
  assert.throws(() => core.autoPlanUndo(tk), /ไม่มีแผนเดิม/);
  // ตั้งค่า: อีเมลกรองรูปแบบ · ชั่วโมงอยู่ใน 0–23
  const op = core.saveOptions(tk, { mailPpcTo: 'ppc@example.com, bad, x@y', mailPpcHour: 30, schedDryDays: -2, hack: 1 });
  same([op.mailPpcTo, op.mailPpcHour, op.schedDryDays, op.hack], ['ppc@example.com', '23', '0', null]);
});
t('ฟีเจอร์ระบบแผนเดิม: QC · งานซ่อม · แผนส่ง/งานฝาก · จัดรถ · งานวันนี้ · นัดดูสี · นัดส่งไฟล์ · KPI · คลังงาน · อีเมล', () => {
  const same = (a, b) => assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), b);
  const st = new ctx.LocalStore('glph_');
  const core = ctx.createCore(st);
  core._setup();
  const tk = core.login('admin', 'admin1234').token;
  const mk = (u, d) => { core.register({ username: u, password: 'pass1', displayName: u, dept: d }); core.updateUser(tk, u, { status: 'approved' }); return core.login(u, 'pass1').token; };
  const qc = mk('qc1', 'QC'), cut = mk('cut1', 'CUT'), dlvU = mk('dlv1', 'DLV'), prnU = mk('prn1', 'PRN');
  const j = core.saveJob(tk, { jobNo: 'G-1', jobName: 'หนังสือ', customer: 'ลูกค้า ก', qty: 1000, unit: 'เล่ม', dueDate: '2026-12-20' }, [
    { seq: 1, dept: 'PRN', targetQty: 2000, colorAppt: '2026-12-10 14:30', colorNote: 'ลูกค้าดูสีปก', items: [{ name: 'ยก 1', target: 1000, part: 'ปก' }, { name: 'ยก 2', target: 1000, part: 'เนื้อใน' }] },
    { seq: 2, dept: 'CUT' }, { seq: 3, dept: 'QC' }]);
  const sid = d => core.getJob(tk, j.jobId).steps.find(s => s.dept === d).stepId;
  // นัดดูสี
  same([core.getJob(tk, j.jobId).steps[0].colorAppt, core.getJob(tk, j.jobId).steps[0].colorNote], ['2026-12-10T14:30', 'ลูกค้าดูสีปก']);
  assert.strictEqual(core.listJobs(tk, { status: 'all' }).find(x => x.jobNo === 'G-1').steps[0].colorAppt, '2026-12-10T14:30');
  // QC: รอบต่อชิ้นส่วนนับเอง · แผนกอื่นใช้ไม่ได้
  assert.throws(() => core.qcSave(cut, { jobId: j.jobId }), /QC/);
  same(core.pickJobs(qc).find(x => x.jobId === j.jobId).parts, ['ปก', 'เนื้อใน']);
  const q1 = core.qcSave(qc, { jobId: j.jobId, part: 'ปก', planDate: '2026-12-08' }), q2 = core.qcSave(qc, { jobId: j.jobId, part: 'ปก' }), q3 = core.qcSave(qc, { jobId: j.jobId, part: 'เนื้อใน' });
  same([q1.round, q2.round, q3.round], [1, 2, 1]);
  same(core.qcResult(qc, q1.qcId, { result: 'fail', defect: 30, note: 'สีเพี้ยน' }).result, 'fail');
  assert.throws(() => core.qcResult(qc, q2.qcId, { result: 'maybe' }), /ไม่ถูกต้อง/);
  same(core.qcList(qc, { open: 1 }).map(r => r.qcId).sort(), [q2.qcId, q3.qcId].sort());
  // งานซ่อม: เลขเอกสาร RW-yymm-001 · ขึ้นตรวจแผนของแผนกเป็นงานด่วน · แผนกติ๊กเสร็จเอง
  const rw = core.rwSave(qc, { jobId: j.jobId, part: 'ปก', shortQty: 30, unit: 'เล่ม', cause: 'QC ไม่ผ่าน', qcId: q1.qcId,
    lines: [{ dept: 'CUT', qty: 30, todo: 'ตัดใหม่', planDate: '2026-12-09', hrs: 1 }, { dept: 'PRN', qty: 30, todo: 'พิมพ์ซ่อม', hrs: 2 }] });
  assert.ok(/^RW-\d{4}-001$/.test(rw[0].docNo) && rw.length === 2);
  const pcr = core.planCheck(cut, '').rows.find(x => x.rw);
  same([pcr.d, pcr.urg, pcr.si, pcr.h, pcr.j], ['CUT', 1, '2026-12-09', 1, 'G-1']);
  same(core.rwList(cut).map(r => r.dept), ['CUT']);
  assert.throws(() => core.rwDone(cut, rw.find(r => r.dept === 'PRN').rwId, true), /ไม่ใช่ของแผนก/);
  // งานวันนี้: ติ๊กหลายรายการ (ขั้นตอน + งานซ่อม) ในครั้งเดียว
  core.completeStep(tk, sid('PRN'));
  const bk = core.bulkComplete(cut, [sid('CUT'), 'rw:' + rw.find(r => r.dept === 'CUT').rwId, sid('QC')]);
  same([bk.ok, bk.errors.length], [2, 1]);
  assert.strictEqual(core.rwList(qc, { open: 1 }).length, 1);
  core.completeStep(tk, sid('QC'));
  same(core.getJob(tk, j.jobId).steps.map(s => s.stage), ['done', 'done', 'done', 'ready']);
  // แผนส่ง: แบ่งส่ง 2 รอบ → งานฝาก → ส่งครบ = ปิดขั้นจัดส่ง + งานเสร็จ
  assert.throws(() => core.dlSave(cut, { jobId: j.jobId }), /จัดส่ง/);
  let L = core.dlList(dlvU, {});
  assert.ok(L.consign.some(x => x.jobId === j.jobId && x.sum.left === 1000));
  const d1 = core.dlSave(dlvU, { jobId: j.jobId, planDate: '2026-12-15', planTime: '09:00', qty: 600, place: 'คลังลูกค้า', zone: 'บางนา', pallets: 8, kg: 3000, storeLoc: 'คลัง A' });
  const d2 = core.dlSave(dlvU, { jobId: j.jobId, planDate: '2026-12-15', planTime: '13:00', qty: 400, zone: 'บางนา', pallets: 6, kg: 1000 });
  const d3j = core.saveJob(tk, { jobNo: 'G-2', jobName: 'ใบปลิว', qty: 50 }, [{ seq: 1, dept: 'PCK' }]);
  core.dlSave(dlvU, { jobId: d3j.jobId, planDate: '2026-12-15', planTime: '10:00', qty: 50, zone: 'รังสิต', pallets: 1 });
  same([d1.round, d2.round, d1.unit], [1, 2, 'เล่ม']);
  same(core.dlAutoTruck(dlvU, '2026-12-15').map(t => [t.truck, t.zone, t.pallets, t.n]), [['คัน 1', 'บางนา', 8, 1], ['คัน 2', 'บางนา', 6, 1], ['คัน 3', 'รังสิต', 1, 1]]);
  same(core.dlSent(dlvU, d1.dlId, 600), { sent: 600, qty: 1000, closed: false });
  L = core.dlList(dlvU, { jobId: j.jobId });
  same([L.sum.sent, L.sum.left, L.rows[0].job.storeLoc], [600, 400, 'คลัง A']);
  assert.strictEqual(core.getJob(tk, j.jobId).steps.find(s => s.dept === 'DLV').stage, 'in_progress');
  same(core.dlSent(dlvU, d2.dlId).closed, true);
  same([core.getJob(tk, j.jobId).status, core.dlList(dlvU, {}).consign.some(x => x.jobId === j.jobId)], ['completed', false]);
  // แผนส่งแบบหน้าต่างเดิม: จำนวนว่าง = ที่เหลือ · แบ่งส่ง + ที่เหลือเป็นงานฝาก (รอเรียก) · บันทึกหลายรอบครั้งเดียว
  const j3 = core.saveJob(tk, { jobNo: 'G-3', jobName: 'โบรชัวร์', qty: 1000, unit: 'ชิ้น' }, [{ seq: 1, dept: 'CUT' }]);
  core.completeStep(tk, core.getJob(tk, j3.jobId).steps.find(s => s.dept === 'CUT').stepId);
  let D = core.dlSaveBatch(dlvU, [{ t: 'add', jobId: j3.jobId, f: { qty: 300, date: '2026-12-16', slot: 'เช้า', place: 'ที่อยู่ลูกค้า', truck: 'คัน 1' } }, { t: 'add', jobId: j3.jobId, f: { qty: '', date: '2026-12-17' }, fk: 1 }]);
  let R3 = D.rows.filter(r => r.jobId === j3.jobId);
  same(R3.map(r => [r.round, r.use, r.fk, r.planDate, r.hrs]), [[1, 300, 0, '2026-12-16', 1], [2, 700, 1, '', 1]]);
  same([D.res.add, D.jobs[j3.jobId].made, D.opts.slot.length > 0], [2, 1, true]);
  assert.throws(() => core.dlSaveBatch(dlvU, [{ t: 'upd', dlId: R3[0].dlId, f: { qty: -5 } }]), /มากกว่า 0/);
  assert.throws(() => core.dlSaveBatch(cut, []), /จัดส่ง/);
  D = core.dlSaveBatch(dlvU, [{ t: 'add', jobId: j3.jobId, f: { qty: 200, date: '2026-12-18' } }, { t: 'upd', dlId: R3[0].dlId, f: { sent: 1 } }]);
  R3 = D.rows.filter(r => r.jobId === j3.jobId);
  same([R3.map(r => r.use), R3[0].sentQty, D.res.closed], [[300, 500, 200], 300, 0]);
  D = core.dlSaveBatch(dlvU, [{ t: 'upd', dlId: R3[2].dlId, f: { sent: 1 } }, { t: 'upd', dlId: R3[1].dlId, f: { date: '2026-12-20', sent: 1 }, fk: 0 }]);
  same([D.res.sent, D.res.closed, core.getJob(tk, j3.jobId).status], [2, 1, 'completed']);
  // นัดส่งไฟล์งาน
  assert.throws(() => core.fdSave(cut, { date: '2026-12-09', customer: 'ก' }), /กราฟฟิก/);
  assert.throws(() => core.fdSave(tk, { date: '2026-12-09' }), /ลูกค้า/);
  const fd = core.fdSave(tk, { date: '2026-12-09', customer: 'ลูกค้า ก', sales: 'เซลล์ ข', item: 'ไฟล์ปก', type: 'ไฟล์งาน' });
  same([fd.status, fd.type], ['รอเข้า', 'ไฟล์งาน']);
  core.fdStatus(tk, fd.fdId, 'เข้าแล้ว');
  same(core.fdList(tk, { open: 1 }).length, 0);
  // KPI รายเดือน
  const k = core.kpi(tk, new Date().toISOString().slice(0, 7));
  assert.ok(k.jobs.done >= 1 && k.qc.fail === 1 && k.depts.some(d => d.code === 'CUT' && d.rework === 1));
  // คลังงานเก่า: ย้ายงานเสร็จออกจากรายการปกติ → ค้นได้ในคลัง → ดึงกลับได้
  assert.strictEqual(core.archiveJobs(tk, 0), 2); // G-1 + G-3
  assert.ok(!core.listJobs(tk, { status: 'all' }).some(x => x.jobNo === 'G-1'));
  assert.ok(core.listJobs(tk, { status: 'archived' }).some(x => x.jobNo === 'G-1'));
  core.unarchiveJob(tk, j.jobId);
  assert.ok(core.listJobs(tk, { status: 'all' }).some(x => x.jobNo === 'G-1'));
  // อีเมล: ร่างได้ · โหมดทดลองส่งไม่ได้ · ส่งผ่าน store.sendMail วันละครั้งเมื่อเปิดใช้
  const mp = core.mailPreview(tk, 'acc');
  assert.ok(/ติดตามงาน/.test(mp.subject) && mp.csv.indexOf('G-2') > 0);
  assert.ok(core.mailPreview(tk, 'ppc').html.indexOf('ไม่มีรายการ') > 0 || core.mailPreview(tk, 'ppc').any);
  core.saveOptions(tk, { mailPpcTo: 'ppc@example.com', mailAccTo: 'acc@example.com', mailPpcHour: 0, mailAccHour: 0 });
  assert.throws(() => core.mailSendNow(tk, 'ppc'), /ส่งอีเมลไม่ได้/);
  const sent = []; st.sendMail = (to, cc, subj, html, att) => sent.push([to, subj, !!att]);
  same(core._mailTick(), []); // ยังไม่เปิดใช้
  core.saveOptions(tk, { mailOn: '1' });
  const tick = core._mailTick(), d = new Date().getDay();
  if (d !== 0) { same(tick, ['ppc: ok', 'acc: ok']); same(core._mailTick(), []); same(sent.map(x => [x[0], x[2]]), [['ppc@example.com', false], ['acc@example.com', true]]); }
  // พนักงานแผนกไม่เห็นอีเมล/ชีตในค่าตั้ง
  assert.ok(!('mailPpcTo' in core.bootstrap(cut).settings) && core.bootstrap(tk).settings.mailPpcTo === 'ppc@example.com');
});
console.log(`\nผ่านทั้งหมด ${n} ชุดทดสอบ`);
