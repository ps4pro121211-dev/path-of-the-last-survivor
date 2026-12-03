/**
 * Core.gs — ตรรกะหลักของระบบติดตามงานพิมพ์ (ไม่ผูกกับ Google Sheets โดยตรง)
 * ใช้ร่วมกันทั้งบน Google Apps Script (SheetStore) และโหมดทดลองในเบราว์เซอร์ (LocalStore)
 *
 * store ต้องมีเมธอด: read(table), insert(table,obj), update(table,key,val,patch),
 *                    remove(table,key,val), uuid(), hash(text), saveFile(name,mime,base64),
 *                    getSecret(name), setSecret(name,value), httpPost(url,headers,body) -> {status,text}
 */

var SCHEMA = {
  Users: ['username', 'passHash', 'salt', 'displayName', 'dept', 'role', 'status', 'createdAt', 'approvedBy'],
  Sessions: ['token', 'username', 'expiresAt'],
  Departments: ['code', 'name', 'order', 'kind', 'subtypes', 'unit', 'sigLabel', 'keywords', 'color', 'active'],
  Jobs: ['jobId', 'jobNo', 'jobName', 'customer', 'openDate', 'dueDate', 'qty', 'unit', 'size', 'pages', 'paper',
    'colors', 'note', 'priority', 'status', 'pdfUrl', 'rawText', 'createdBy', 'createdAt', 'updatedAt', 'plannedBy', 'plannedAt'],
  Steps: ['stepId', 'jobId', 'seq', 'dept', 'subtype', 'detail', 'unit', 'targetQty', 'targetSigs', 'wasteAllow',
    'paperType', 'paperBrand', 'paperSize', 'reams', 'status', 'goodQty', 'wasteQty', 'doneSigs', 'assignee',
    'startedAt', 'finishedAt', 'updatedAt', 'items'],
  Logs: ['logId', 'stepId', 'jobId', 'dept', 'username', 'at', 'action', 'good', 'waste', 'sigs', 'note', 'item'],
  Settings: ['key', 'value']
};

/** kind: plan | purchase | print | fold | general */
var DEFAULT_DEPARTMENTS = [
  { code: 'PPC', name: 'PPC วางแผน/ติดตาม', order: 1, kind: 'plan', subtypes: '', unit: '', sigLabel: '', keywords: '', color: '#1e40af' },
  { code: 'PUR', name: 'จัดซื้อ', order: 2, kind: 'purchase', subtypes: 'สั่งกระดาษ,สั่งวัสดุอื่นๆ', unit: 'รีม', sigLabel: '', keywords: 'กระดาษ,รีม,สั่งซื้อ', color: '#7c3aed' },
  { code: 'GRA', name: 'กราฟฟิค', order: 3, kind: 'general', subtypes: '', unit: 'งาน', sigLabel: '', keywords: 'กราฟฟิค,กราฟิก,อาร์ตเวิร์ค,artwork,ไฟล์งาน,ออกแบบ,จัดหน้า', color: '#db2777' },
  { code: 'ODM', name: 'ออดิมา', order: 4, kind: 'general', subtypes: '', unit: 'แผ่น', sigLabel: '', keywords: 'ออดิมา,ปรู๊ฟ,proof,ดิจิตอล', color: '#ea580c' },
  { code: 'PLT', name: 'เพลท', order: 4, kind: 'general', subtypes: '', unit: 'กรอบ', sigLabel: '', keywords: 'เพลท,เพลต,plate,ctp', color: '#0891b2' },
  { code: 'PRN', name: 'พิมพ์', order: 6, kind: 'print', subtypes: 'เครื่องพิมพ์ 1,เครื่องพิมพ์ 2,เครื่องพิมพ์ 3,เครื่องพิมพ์ 4,เครื่องพิมพ์ 5', unit: 'แผ่น', sigLabel: 'ยกพิมพ์', keywords: 'พิมพ์,4 สี,สี่สี,offset', color: '#16a34a' },
  { code: 'CUT', name: 'ตัด', order: 7, kind: 'general', subtypes: 'ตัดเข้าเครื่อง,ตัดงานสำเร็จ,อื่นๆ', unit: 'แผ่น', sigLabel: '', keywords: 'ตัด,ตัดเจียน', color: '#65a30d' },
  { code: 'FLD', name: 'พับ', order: 8, kind: 'fold', subtypes: '', unit: 'แผ่น', sigLabel: 'ยกพับ', keywords: 'พับ', color: '#ca8a04' },
  { code: 'BND', name: 'เข้าเล่ม', order: 9, kind: 'general', subtypes: 'ไสกาว,เย็บ', unit: 'เล่ม', sigLabel: '', keywords: 'เข้าเล่ม,ไสกาว,เย็บมุงหลังคา,เย็บลวด,เย็บ', color: '#9333ea' },
  { code: 'HCV', name: 'ปกแข็ง', order: 10, kind: 'general', subtypes: 'เย็บกี่หุ้มปกแข็ง,จั่วปัง,เข้าห่วง', unit: 'เล่ม', sigLabel: '', keywords: 'ปกแข็ง,เย็บกี่,จั่วปัง,ห่วง', color: '#be123c' },
  { code: 'LAM', name: 'เคลือบ', order: 11, kind: 'general', subtypes: 'ลามิเนต,PVC,งานทำมือ,งานนับ', unit: 'แผ่น', sigLabel: '', keywords: 'เคลือบ,ลามิเนต,laminate,pvc,ทำมือ,นับ', color: '#0d9488' },
  { code: 'DIE', name: 'ไดคัท', order: 12, kind: 'general', subtypes: 'ปะกาว,ปั๊มแมนนวล,ปั๊มออโต้', unit: 'ชิ้น', sigLabel: '', keywords: 'ไดคัท,die cut,diecut,ปะกาว,ปั๊ม', color: '#4f46e5' },
  { code: 'QC', name: 'QC ตรวจสอบ', order: 13, kind: 'general', subtypes: '', unit: 'ชิ้น', sigLabel: '', keywords: 'qc,ตรวจสอบคุณภาพ', color: '#0f766e' },
  { code: 'PCK', name: 'แพ็ค', order: 14, kind: 'general', subtypes: '', unit: 'กล่อง', sigLabel: '', keywords: 'แพ็ค,แพค,บรรจุ,ห่อ', color: '#57534e' },
  { code: 'OTH', name: 'อื่นๆ', order: 15, kind: 'general', subtypes: '', unit: 'ชิ้น', sigLabel: '', keywords: '', color: '#64748b' }
];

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

  function departments() {
    var list = store.read('Departments').map(function (d) {
      return {
        code: str(d.code), name: str(d.name), order: num(d.order), kind: str(d.kind) || 'general',
        subtypes: str(d.subtypes), unit: str(d.unit), sigLabel: str(d.sigLabel), keywords: str(d.keywords),
        color: str(d.color) || '#64748b', active: str(d.active) !== 'FALSE' && d.active !== false
      };
    });
    list.sort(function (a, b) { return a.order - b.order; });
    return list;
  }

  function settings() {
    var s = {};
    Object.keys(DEFAULT_PARSER).forEach(function (k) { s[k] = DEFAULT_PARSER[k]; });
    store.read('Settings').forEach(function (r) { if (r.key) s[r.key] = str(r.value); });
    return s;
  }

  function ensureSeed() {
    if (store.read('Departments').length === 0) {
      DEFAULT_DEPARTMENTS.forEach(function (d) {
        var o = pick(d, SCHEMA.Departments); o.active = 'TRUE'; store.insert('Departments', o);
      });
    }
    if (store.read('Users').length === 0) {
      var salt = store.uuid();
      store.insert('Users', {
        username: 'admin', passHash: hashPw('admin1234', salt), salt: salt, displayName: 'ผู้ดูแลระบบ (PPC)',
        dept: 'PPC', role: 'admin', status: 'approved', createdAt: nowIso(), approvedBy: 'system'
      });
    }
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
  function normItems(v) {
    var list = v;
    if (typeof v === 'string') { try { list = v ? JSON.parse(v) : []; } catch (e) { list = []; } }
    if (!Array.isArray(list)) return [];
    return list.filter(function (it) { return it && str(it.name); }).map(function (it) {
      return {
        name: str(it.name).slice(0, 200), target: num(it.target), allow: num(it.allow), sheets: num(it.sheets), after: num(it.after),
        unit: str(it.unit).slice(0, 20), info: str(it.info).slice(0, 500), good: num(it.good), waste: num(it.waste),
        done: it.done === true || it.done === 'true'
      };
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
      startedAt: str(s.startedAt), finishedAt: str(s.finishedAt), updatedAt: str(s.updatedAt)
    };
  }
  function normJob(j, withRaw) {
    var o = {};
    SCHEMA.Jobs.forEach(function (c) { o[c] = str(j[c]); });
    o.qty = num(j.qty);
    if (!withRaw) delete o.rawText;
    return o;
  }

  /** คำนวณสถานะของแต่ละขั้นตอน: upcoming (รอขั้นก่อนหน้า) / ready / in_progress / done / skipped */
  function annotate(steps) {
    steps.sort(function (a, b) { return a.seq - b.seq; });
    steps.forEach(function (s) {
      var blockers = steps.filter(function (o) {
        return o.seq < s.seq && o.status !== 'done' && o.status !== 'skipped';
      });
      s.waitingFor = blockers.map(function (o) { return o.dept; });
      if (s.status === 'done' || s.status === 'skipped' || s.status === 'in_progress') s.stage = s.status;
      else s.stage = blockers.length ? 'upcoming' : 'ready';
    });
    return steps;
  }

  function stepsByJob() {
    var map = {};
    store.read('Steps').forEach(function (r) {
      var s = normStep(r);
      (map[s.jobId] = map[s.jobId] || []).push(s);
    });
    Object.keys(map).forEach(function (k) { annotate(map[k]); });
    return map;
  }

  function addLog(user, step, action, good, waste, sigs, note, item) {
    store.insert('Logs', {
      logId: store.uuid(), stepId: step.stepId, jobId: step.jobId, dept: step.dept, username: user.username,
      at: nowIso(), action: action, good: good || 0, waste: waste || 0, sigs: sigs || 0, note: note || '', item: item || ''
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

  api.login = function (username, password) {
    ensureSeed();
    username = str(username).toLowerCase();
    var u = store.read('Users').filter(function (x) { return String(x.username).toLowerCase() === username; })[0];
    if (!u || u.passHash !== hashPw(str(password), u.salt)) fail('ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
    if (u.status === 'pending') fail('บัญชีของคุณรอการอนุมัติจากผู้ดูแลระบบ');
    if (u.status !== 'approved') fail('บัญชีของคุณถูกระงับ กรุณาติดต่อผู้ดูแลระบบ');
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
    return { departments: departments().filter(function (d) { return d.active; }).map(function (d) { return { code: d.code, name: d.name }; }) };
  };

  api.bootstrap = function (token) {
    var u = auth(token);
    var ai = aiConfig();
    var planning = u.role === 'admin' ? store.read('Jobs').filter(function (j) { return j.status === 'planning'; }).length : 0;
    return { user: publicUser(u), departments: departments(), settings: settings(), ai: { enabled: !!ai.key, model: ai.model }, planningJobs: planning };
  };

  api.changePassword = function (token, oldPw, newPw) {
    var u = auth(token);
    if (u.passHash !== hashPw(str(oldPw), u.salt)) fail('รหัสผ่านเดิมไม่ถูกต้อง');
    if (str(newPw).length < 4) fail('รหัสผ่านใหม่ต้องยาวอย่างน้อย 4 ตัวอักษร');
    var salt = store.uuid();
    store.update('Users', 'username', u.username, { salt: salt, passHash: hashPw(str(newPw), salt) });
    return true;
  };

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
    if (p.status && p.status !== 'approved') {
      store.read('Sessions').filter(function (s) { return s.username === username; })
        .forEach(function (s) { store.remove('Sessions', 'token', s.token); });
    }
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
        active: d.active === false || d.active === 'FALSE' ? 'FALSE' : 'TRUE'
      };
      if (existing[d.code]) store.update('Departments', 'code', d.code, row); else store.insert('Departments', row);
    });
    // แผนกที่ถูกลบออกจากรายการ -> ปิดการใช้งาน (ไม่ลบเพื่อเก็บประวัติ)
    Object.keys(existing).forEach(function (c) {
      if (!seen[c]) store.update('Departments', 'code', c, { active: 'FALSE' });
    });
    return departments();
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

  // ----- งาน (Jobs) -----
  /** ภาพรวมทุกงาน — เฉพาะ PPC/admin (พนักงานแผนกเห็นเฉพาะงานของแผนกตัวเองผ่าน deptQueue) */
  api.listJobs = function (token, filter) {
    auth(token, { admin: true });
    filter = filter || {};
    var steps = stepsByJob();
    var jobs = store.read('Jobs').map(function (j) {
      var o = normJob(j);
      o.steps = (steps[o.jobId] || []).map(function (s) {
        return { stepId: s.stepId, seq: s.seq, dept: s.dept, subtype: s.subtype, stage: s.stage, goodQty: s.goodQty, targetQty: s.targetQty };
      });
      return o;
    });
    if (filter.status && filter.status !== 'all') {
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

    var jobs = store.read('Jobs');
    var dupe = str(job.jobNo) && jobs.filter(function (x) { return str(x.jobNo) === str(job.jobNo) && x.jobId !== job.jobId; })[0];
    if (dupe) fail('เลขที่งาน ' + job.jobNo + ' มีอยู่แล้วในระบบ');

    var jobId = str(job.jobId);
    var data = {};
    ['jobNo', 'jobName', 'customer', 'openDate', 'dueDate', 'unit', 'size', 'pages', 'paper', 'colors', 'note', 'priority']
      .forEach(function (c) { data[c] = str(job[c]); });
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
        if (d0(row.dept).kind === 'print' || d0(row.dept).kind === 'fold') row.targetSigs = items.length;
      }
      if (s.stepId && existing[s.stepId]) {
        keep[s.stepId] = true;
        if (items.length) {
          row.goodQty = items.reduce(function (a, it) { return a + it.good; }, 0);
          row.wasteQty = items.reduce(function (a, it) { return a + it.waste; }, 0);
          row.doneSigs = items.filter(function (it) { return it.done; }).length;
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
        if (s.stage === 'skipped') return;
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

  api.startStep = function (token, stepId) {
    var user = auth(token);
    var s = getStepForUser(user, stepId);
    if (s.stage === 'in_progress') return true;
    if (s.stage === 'done') fail('ขั้นตอนนี้เสร็จแล้ว');
    if (s.stage === 'upcoming' && user.role !== 'admin') fail('ยังไม่พร้อมผลิต — รอ: ' + s.waitingFor.join(', '));
    store.update('Steps', 'stepId', stepId, { status: 'in_progress', assignee: user.username, startedAt: s.startedAt || nowIso(), updatedAt: nowIso() });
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
      patch.doneSigs = s.items.filter(function (it) { return it.done; }).length;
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
        var c = counts[s.dept]; if (!c) return;
        if (s.stage === 'done') { if (j.status !== 'completed') c.done++; } else if (c[s.stage] !== undefined) c[s.stage]++;
      });
    });
    return counts;
  };

  /** หน้ามอนิเตอร์สำหรับ PPC: แต่ละแผนก/เครื่อง กำลังทำงานอะไร มีงานอะไรรอ และยอดผลิตวันนี้ */
  api.monitor = function (token) {
    auth(token, { admin: true });
    var jobs = byKey(store.read('Jobs').map(function (j) { return normJob(j); }), 'jobId');
    var steps = stepsByJob();
    var today = new Date(); today.setHours(0, 0, 0, 0);
    var t0 = today.getTime();
    var last = {}, out = {};
    store.read('Logs').forEach(function (l) {
      var at = new Date(l.at).getTime();
      if (!last[l.stepId] || at > last[l.stepId].t) last[l.stepId] = { t: at, at: l.at, user: l.username, action: l.action, item: l.item || '' };
      if (at >= t0 && l.action === 'output') {
        var o = out[l.dept] = out[l.dept] || { good: 0, waste: 0, logs: 0 };
        o.good += num(l.good); o.waste += num(l.waste); o.logs++;
      }
    });
    var depts = departments().filter(function (d) { return d.active && d.kind !== 'plan'; });
    var res = {};
    depts.forEach(function (d) { res[d.code] = { dept: d.code, working: [], ready: [], upcoming: [], doneToday: 0, today: out[d.code] || { good: 0, waste: 0, logs: 0 } }; });
    function brief(s, j, all) {
      var items = s.items || [];
      var cur = items.filter(function (it) { return !it.done; })[0];
      var next = all.filter(function (o) { return o.seq > s.seq; });
      return {
        stepId: s.stepId, jobId: j.jobId, jobNo: j.jobNo, jobName: j.jobName, customer: j.customer, dueDate: j.dueDate, priority: j.priority,
        onHold: j.status === 'hold', subtype: s.subtype, assignee: s.assignee, startedAt: s.startedAt, unit: s.unit,
        goodQty: s.goodQty, wasteQty: s.wasteQty, targetQty: s.targetQty, wasteAllow: s.wasteAllow,
        itemsDone: items.filter(function (it) { return it.done; }).length, itemsTotal: items.length, currentItem: cur ? cur.name : '',
        waitingFor: s.waitingFor || [], last: last[s.stepId] || null,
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
        else if (s.stage === 'upcoming') r.upcoming.push(brief(s, j, steps[jobId]));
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
    var depts = departments().filter(function (d) { return d.active && d.kind !== 'plan'; });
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
  api.aiChat = function (token, messages) {
    var user = auth(token);
    messages = (messages || []).filter(function (m) { return m && str(m.text); }).slice(-12);
    if (!messages.length || messages[messages.length - 1].role !== 'user') fail('กรุณาพิมพ์คำถาม');
    var deptMap = byKey(departments(), 'code');
    var today = new Date();
    var system = [
      'คุณคือผู้ช่วย AI ของระบบติดตามและวางแผนงานพิมพ์ในโรงพิมพ์ ตอบเป็นภาษาไทย กระชับ เข้าใจง่าย',
      'วันนี้คือ ' + today.toISOString().slice(0, 10) + ' (ค.ศ.) — เวลาแสดงวันที่ให้ใช้รูปแบบ วัน/เดือน/ปี พ.ศ.',
      'ผู้ถาม: ' + user.displayName + ' แผนก ' + ((deptMap[user.dept] && deptMap[user.dept].name) || user.dept) + (user.role === 'admin' ? ' (PPC/ผู้ดูแล เห็นทุกงาน)' : ' (เห็นเฉพาะงานที่เกี่ยวกับแผนกตัวเอง)'),
      'ตอบโดยอ้างอิงจากข้อมูลงานด้านล่างเท่านั้น ระบุเลขที่งานเสมอ ถ้าข้อมูลไม่มีให้บอกตรงๆ ว่าไม่พบ ห้ามแต่งข้อมูล',
      'คุณแก้ไขข้อมูลในระบบไม่ได้ ถ้าผู้ใช้ขอให้บันทึกหรือแก้ ให้แนะนำวิธีทำในหน้าเว็บ (เช่น ปุ่ม "บันทึกยอดผลิต", "ปิดงาน ส่งต่อ")',
      'ความหมายสถานะ: "รอขั้นก่อนหน้า" = งานที่จะเข้ามา, "พร้อมผลิต" = ขั้นก่อนหน้าเสร็จแล้ว ดึงเข้าผลิตได้',
      '',
      '===== ข้อมูลงานปัจจุบัน =====',
      chatContext(user) || '(ไม่มีงาน)'
    ].join('\n');
    var contents = messages.map(function (m) {
      return { role: m.role === 'model' ? 'model' : 'user', parts: [{ text: str(m.text).slice(0, 4000) }] };
    });
    return { text: gemini(null, { contents: contents, system: system, temperature: 0.3 }) };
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
    var salt2 = store.uuid();
    if (!store.read('Users').some(function (u) { return u.username === 'newstaff'; })) {
      store.insert('Users', { username: 'newstaff', passHash: hashPw('1234', salt2), salt: salt2, displayName: 'พนักงานใหม่ (รออนุมัติ)',
        dept: 'PRN', role: 'user', status: 'pending', createdAt: nowIso(), approvedBy: '' });
    }
    function d(offset) { var t = new Date(Date.now() + offset * 864e5); return t.toISOString().slice(0, 10); }
    var samples = [
      { job: { jobNo: 'DEMO-6912-001', jobName: 'หนังสือเรียนคณิตศาสตร์ ป.4', customer: 'สำนักพิมพ์ตัวอย่าง', openDate: d(-3), dueDate: d(7), qty: 3000, unit: 'เล่ม', size: 'A4', pages: '160', paper: 'ปอนด์ 70 แกรม / ปก อาร์ตการ์ด 260 แกรม', colors: '4/4', priority: '1' },
        steps: [
          { seq: 1, dept: 'PUR', subtype: 'สั่งกระดาษ', detail: 'กระดาษปอนด์ 70g 31x43" / อาร์ตการ์ด 260g 25x36"', paperType: 'ปอนด์ 70 แกรม', paperBrand: 'Double A', paperSize: '31x43', reams: 120, unit: 'รีม', _status: 'done' },
          { seq: 2, dept: 'GRA', detail: 'จัดหน้า 160 หน้า + ปก', _status: 'done' },
          { seq: 3, dept: 'ODM', detail: 'ปรู๊ฟดิจิตอลให้ลูกค้าเซ็น', targetQty: 2, _status: 'in_progress' },
          { seq: 3, dept: 'PLT', detail: 'เพลทเนื้อใน + ปก', unit: 'กรอบ', _status: 'ready', items: [
            { name: 'ปก (4/0)', target: 1, unit: 'กรอบ', info: '4 แผ่น/กรอบ · พิมพ์หน้าเดียว' },
            { name: 'เนื้อใน ยก 1-5 (1/1)', target: 5, unit: 'กรอบ', info: '2 แผ่น/กรอบ · กลับนอก' },
            { name: 'เนื้อใน ยก 6-10 (1/1)', target: 5, unit: 'กรอบ', info: '2 แผ่น/กรอบ · กลับนอก' }] },
          { seq: 4, dept: 'PRN', subtype: 'เครื่องพิมพ์ 2', detail: 'ปก 4/0 + เนื้อใน 1/1 สี', items: [
            { name: 'ยก 1 · ปก', sheets: 1500, after: 100, target: 1600, allow: 150, unit: 'แผ่น', info: '4/0 · อาร์ตการ์ด 260g · 25×36' },
            { name: 'ยก 2 · เนื้อใน 1-16', sheets: 3000, after: 100, target: 3100, allow: 150, unit: 'แผ่น', info: '1/1 · ปอนด์ 70g · 31×43' },
            { name: 'ยก 3 · เนื้อใน 17-32', sheets: 3000, after: 100, target: 3100, allow: 150, unit: 'แผ่น', info: '1/1 · ปอนด์ 70g · 31×43' }] },
          { seq: 5, dept: 'FLD', detail: 'พับ 16 หน้า 10 ยก', targetSigs: 10, targetQty: 30000 },
          { seq: 6, dept: 'BND', subtype: 'ไสกาว', detail: 'ไสกาวปกอ่อน', targetQty: 3000 },
          { seq: 7, dept: 'CUT', subtype: 'ตัดงานสำเร็จ', detail: 'ตัดเจียน 3 ด้าน', targetQty: 3000 },
          { seq: 8, dept: 'QC', targetQty: 3000 },
          { seq: 9, dept: 'PCK', detail: 'แพ็คห่อละ 20 เล่ม', targetQty: 150 }
        ] },
      { job: { jobNo: 'DEMO-6912-002', jobName: 'กล่องสบู่สมุนไพร', customer: 'บริษัท ตัวอย่าง จำกัด', openDate: d(-6), dueDate: d(2), qty: 10000, unit: 'ใบ', size: '8x5x3 ซม.', paper: 'กล่องแป้งหลังเทา 350 แกรม', colors: '4/0', priority: '2' },
        steps: [
          { seq: 1, dept: 'PUR', subtype: 'สั่งกระดาษ', detail: 'กล่องแป้ง 350g', paperType: 'กล่องแป้งหลังเทา 350g', paperBrand: 'SCG', paperSize: '25x36', reams: 12, unit: 'รีม', _status: 'done' },
          { seq: 2, dept: 'GRA', _status: 'done' },
          { seq: 3, dept: 'PLT', unit: 'กรอบ', _status: 'done', items: [{ name: 'ตัวกล่อง (4/0)', target: 1, unit: 'กรอบ', info: '4 แผ่น/กรอบ' }] },
          { seq: 4, dept: 'PRN', subtype: 'เครื่องพิมพ์ 1', detail: '4 สี 1 ยก', wasteAllow: 150, _status: 'in_progress', _good: 1200, _waste: 40, _sigs: 0, items: [
            { name: 'ยก 1 · ตัวกล่อง', sheets: 2500, after: 100, target: 2600, allow: 150, unit: 'แผ่น', info: '4/0 · กล่องแป้งหลังเทา 350g · 25×36' }] },
          { seq: 5, dept: 'LAM', subtype: 'PVC', detail: 'เคลือบ PVC ด้าน', targetQty: 2500 },
          { seq: 6, dept: 'DIE', subtype: 'ปั๊มออโต้', detail: 'ไดคัทตามแบบ', targetQty: 10000 },
          { seq: 7, dept: 'DIE', subtype: 'ปะกาว', detail: 'ปะกาวข้าง', targetQty: 10000 },
          { seq: 8, dept: 'QC', targetQty: 10000 },
          { seq: 9, dept: 'PCK', targetQty: 20 }
        ] },
      { job: { jobNo: 'DEMO-6912-003', jobName: 'สมุดโน้ตปกแข็ง ห่วง', customer: 'ร้านเครื่องเขียนตัวอย่าง', openDate: d(-1), dueDate: d(14), qty: 500, unit: 'เล่ม', size: 'A5', pages: '100', paper: 'ถนอมสายตา 80 แกรม', colors: '1/1', priority: '' },
        steps: [
          { seq: 1, dept: 'PUR', subtype: 'สั่งกระดาษ', detail: 'ถนอมสายตา 80g', paperType: 'ถนอมสายตา 80 แกรม', paperBrand: 'Green Read', paperSize: '31x43', reams: 8, unit: 'รีม' },
          { seq: 2, dept: 'GRA' },
          { seq: 3, dept: 'PLT', unit: 'กรอบ', items: [{ name: 'เนื้อใน (1/1)', target: 3, unit: 'กรอบ', info: '2 แผ่น/กรอบ' }] },
          { seq: 4, dept: 'PRN', subtype: 'เครื่องพิมพ์ 4', items: [
            { name: 'ยก 1 · เนื้อใน', sheets: 1000, after: 50, target: 1050, allow: 50, unit: 'แผ่น', info: '1/1' },
            { name: 'ยก 2 · เนื้อใน', sheets: 1000, after: 50, target: 1050, allow: 50, unit: 'แผ่น', info: '1/1' },
            { name: 'ยก 3 · เนื้อใน', sheets: 1000, after: 50, target: 1050, allow: 50, unit: 'แผ่น', info: '1/1' }] },
          { seq: 5, dept: 'CUT', subtype: 'ตัดเข้าเครื่อง', targetQty: 3200 },
          { seq: 6, dept: 'HCV', subtype: 'เข้าห่วง', targetQty: 500 },
          { seq: 7, dept: 'QC', targetQty: 500 },
          { seq: 8, dept: 'PCK', targetQty: 10 }
        ] }
    ];
    // งานที่อัปโหลดเข้าระบบแล้ว แต่ PPC ยังไม่ลงแผนผลิต
    samples.push(
      { draft: true, job: { jobNo: 'DEMO-6912-004', jobName: 'โบรชัวร์พับ 3 ตอน', customer: 'บริษัท ตัวอย่างการตลาด จำกัด', openDate: d(0), dueDate: d(4), qty: 5000, unit: 'แผ่น', size: 'A4 พับ 3', paper: 'อาร์ตมัน 128 แกรม', colors: '4/4', priority: '1' },
        steps: [{ seq: 1, dept: 'PUR', subtype: 'สั่งกระดาษ', paperType: 'อาร์ตมัน 128 แกรม', reams: 6, unit: 'รีม' }, { seq: 1, dept: 'GRA' }, { seq: 2, dept: 'PLT', unit: 'กรอบ', items: [{ name: 'ยก 1 (4/4)', target: 2, unit: 'กรอบ' }] },
          { seq: 3, dept: 'PRN', items: [{ name: 'ยก 1 · ตัวโบรชัวร์', sheets: 2500, after: 100, allow: 120, target: 2600, unit: 'แผ่น' }] }, { seq: 4, dept: 'FLD', targetQty: 5000 }, { seq: 5, dept: 'PCK' }] },
      { draft: true, job: { jobNo: 'DEMO-6912-005', jobName: 'สติ๊กเกอร์ฉลากขวด', customer: 'ร้านกาแฟตัวอย่าง', openDate: d(0), dueDate: d(12), qty: 3000, unit: 'ดวง', size: '6×4 ซม.', paper: 'สติ๊กเกอร์ PP', colors: '4/0', priority: '' },
        steps: [] }
    );
    samples.forEach(function (smp) {
      if (store.read('Jobs').some(function (j) { return j.jobNo === smp.job.jobNo; })) return;
      var saved = api.saveJob(token, smp.job, smp.steps, { draft: smp.draft });
      saved.steps.forEach(function (st, i) {
        var src = smp.steps.filter(function (x) { return x.seq === st.seq && x.dept === st.dept && (x.subtype || '') === st.subtype; })[0];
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
