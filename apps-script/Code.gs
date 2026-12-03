/**
 * Code.gs — จุดเข้าเว็บแอป + ตัวเก็บข้อมูลบน Google Sheets
 *
 * วิธีใช้งาน (ดูละเอียดใน README.md):
 *  1) สร้าง Google Sheet ใหม่ > ส่วนขยาย > Apps Script
 *  2) คัดลอกไฟล์ Code.gs, Core.gs, Index.html, appsscript.json ไปวาง
 *  3) เลือกฟังก์ชัน setup แล้วกด Run (อนุญาตสิทธิ์) — ระบบจะสร้างแท็บข้อมูลทั้งหมดให้
 *  4) Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone)
 */

/** เมธอดที่มีการเขียนข้อมูล ต้องล็อกเพื่อกันการบันทึกชนกัน (aiChat / aiParsePdf ไม่ล็อก เพราะใช้เวลานานและอ่านอย่างเดียว) */
var WRITE_METHODS = {
  register: 1, login: 1, logout: 1, changePassword: 1, updateUser: 1, deleteUser: 1, saveDepartments: 1, applyFactoryDefaults: 1, importFactory: 1, saveStaff: 1, deleteStaff: 1, saveDepartment: 1,
  saveSettings: 1, saveJob: 1, setJobStatus: 1, deleteJob: 1, startStep: 1, logProduction: 1,
  completeStep: 1, reopenStep: 1, skipStep: 1, seedDemo: 1, registerInfo: 1, saveAiConfig: 1, releaseJobs: 1,
  bootstrap: 1 // ครั้งแรกหลังอัปเดตโค้ด จะอัปเกรดแผนก/เครื่องจักรตามโรงงานให้อัตโนมัติ
};

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('ระบบติดตามและวางแผนงานพิมพ์')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, maximum-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** ตัวกลางเรียก API จากหน้าเว็บ: google.script.run.api('login', [user, pass]) */
function api(method, args) {
  if (method.charAt(0) === '_') throw new Error('Unknown method');
  var core = createCore(new SheetStore(getSpreadsheet_()));
  if (typeof core[method] !== 'function') throw new Error('Unknown method: ' + method);
  if (!WRITE_METHODS[method]) return core[method].apply(null, args || []);
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var result = core[method].apply(null, args || []);
    SpreadsheetApp.flush();
    return result;
  } finally {
    lock.releaseLock();
  }
}

/** รันครั้งแรกจากหน้า Apps Script เพื่อสร้างแท็บและข้อมูลเริ่มต้น */
function setup() {
  var store = new SheetStore(getSpreadsheet_());
  Object.keys(SCHEMA).forEach(function (t) { store.sheet(t); });
  createCore(store)._setup();
  Logger.log('ตั้งค่าเรียบร้อย — ผู้ดูแลเริ่มต้น: admin / admin1234 (กรุณาเปลี่ยนรหัสผ่าน)');
}

function getSpreadsheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
}

/** เก็บข้อมูลแบบตาราง: 1 แท็บ = 1 ตาราง, แถวแรกเป็นหัวคอลัมน์ */
function SheetStore(ss) {
  var cache = {};
  var sheets = {};
  var tz = ss.getSpreadsheetTimeZone();

  function cols(name) { return SCHEMA[name]; }

  this.sheet = function (name) {
    if (sheets[name]) return sheets[name];
    var c = cols(name);
    var sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.getRange(1, 1, 1, c.length).setValues([c]).setFontWeight('bold').setBackground('#e2e8f0');
      sh.setFrozenRows(1);
      sh.getRange(1, 1, sh.getMaxRows(), c.length).setNumberFormat('@');
    } else {
      var lastCol = Math.max(sh.getLastColumn(), 1);
      var header = sh.getRange(1, 1, 1, lastCol).getValues()[0];
      var missing = c.filter(function (x) { return header.indexOf(x) < 0; });
      if (missing.length) {
        sh.getRange(1, header.filter(String).length + 1, 1, missing.length).setValues([missing]).setFontWeight('bold');
      }
    }
    sheets[name] = sh;
    return sh;
  };

  function header(name) {
    var sh = this_.sheet(name);
    return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  }

  function cell(v) {
    if (v instanceof Date) {
      var hms = Utilities.formatDate(v, tz, 'HH:mm:ss');
      return hms === '00:00:00' ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : v.toISOString();
    }
    return v;
  }

  var this_ = this;

  this.read = function (name) {
    if (cache[name]) return cache[name].rows;
    var sh = this_.sheet(name);
    var h = header(name);
    var last = sh.getLastRow();
    var rows = [];
    if (last > 1) {
      var values = sh.getRange(2, 1, last - 1, h.length).getValues();
      values.forEach(function (r, i) {
        var o = { _row: i + 2 };
        h.forEach(function (k, ci) { if (k) o[k] = cell(r[ci]); });
        rows.push(o);
      });
    }
    cache[name] = { header: h, rows: rows };
    return rows;
  };

  function toRow(name, obj) {
    return cache[name].header.map(function (k) {
      var v = obj[k];
      return v === undefined || v === null ? '' : v;
    });
  }

  this.insert = function (name, obj) {
    var rows = this_.read(name);
    var sh = this_.sheet(name);
    var row = sh.getLastRow() + 1;
    if (row > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), 200);
    var h = cache[name].header;
    sh.getRange(row, 1, 1, h.length).setNumberFormat('@').setValues([toRow(name, obj)]);
    var copy = { _row: row };
    Object.keys(obj).forEach(function (k) { copy[k] = obj[k]; });
    rows.push(copy);
    return copy;
  };

  this.update = function (name, key, val, patch) {
    var rows = this_.read(name);
    var sh = this_.sheet(name);
    rows.forEach(function (r) {
      if (String(r[key]) !== String(val)) return;
      Object.keys(patch).forEach(function (k) { r[k] = patch[k]; });
      var h = cache[name].header;
      sh.getRange(r._row, 1, 1, h.length).setNumberFormat('@').setValues([toRow(name, r)]);
    });
  };

  this.remove = function (name, key, val) {
    var rows = this_.read(name);
    var sh = this_.sheet(name);
    var targets = rows.filter(function (r) { return String(r[key]) === String(val); })
      .map(function (r) { return r._row; }).sort(function (a, b) { return b - a; });
    targets.forEach(function (rowNo) { sh.deleteRow(rowNo); });
    if (targets.length) delete cache[name];
  };

  /** เขียนทับข้อมูลทั้งตารางครั้งเดียว (เร็วกว่าเพิ่มทีละแถว — ใช้ตอนนำเข้าเครื่องจักร/พนักงาน) */
  this.replaceAll = function (name, list) {
    this_.read(name);
    var sh = this_.sheet(name), h = cache[name].header, last = sh.getLastRow();
    if (last > 1) sh.getRange(2, 1, last - 1, h.length).clearContent();
    if (list.length) {
      if (list.length + 1 > sh.getMaxRows()) sh.insertRowsAfter(sh.getMaxRows(), list.length + 1 - sh.getMaxRows());
      sh.getRange(2, 1, list.length, h.length).setNumberFormat('@').setValues(list.map(function (o) { return toRow(name, o); }));
    }
    delete cache[name];
  };

  /** อ่านแท็บจาก Google Sheets อื่น (เช่น ชีตแผนผลิต) — คืนค่าเป็นตาราง 2 มิติตามที่แสดงในชีต หรือ null ถ้าไม่มีแท็บ */
  this.readExternal = function (id, tab) {
    var sh = SpreadsheetApp.openById(id).getSheetByName(tab);
    if (!sh) return null;
    var lr = Math.min(sh.getLastRow(), 1000), lc = Math.min(sh.getLastColumn(), 30);
    return lr && lc ? sh.getRange(1, 1, lr, lc).getDisplayValues() : [];
  };

  this.uuid = function () { return Utilities.getUuid().replace(/-/g, ''); };

  this.hash = function (text) {
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
    return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
  };

  /** ค่าลับ (เช่น Gemini API key) เก็บใน Script Properties — ไม่อยู่ในชีต และไม่ถูกส่งไปที่หน้าเว็บ */
  this.getSecret = function (name) { return PropertiesService.getScriptProperties().getProperty(name) || ''; };
  this.setSecret = function (name, value) {
    var props = PropertiesService.getScriptProperties();
    if (value) props.setProperty(name, value); else props.deleteProperty(name);
  };

  this.httpPost = function (url, headers, body) {
    var res = UrlFetchApp.fetch(url, {
      method: 'post', contentType: 'application/json', headers: headers,
      payload: JSON.stringify(body), muteHttpExceptions: true
    });
    return { status: res.getResponseCode(), text: res.getContentText() };
  };

  /** บันทึกไฟล์ PDF ใบสั่งงานลง Google Drive โฟลเดอร์ "ใบสั่งงาน-PDF" */
  this.saveFile = function (fileName, mime, base64) {
    var props = PropertiesService.getScriptProperties();
    var folderId = props.getProperty('PDF_FOLDER_ID');
    var folder;
    try { folder = folderId ? DriveApp.getFolderById(folderId) : null; } catch (e) { folder = null; }
    if (!folder) {
      folder = DriveApp.createFolder('ใบสั่งงาน-PDF');
      props.setProperty('PDF_FOLDER_ID', folder.getId());
    }
    var blob = Utilities.newBlob(Utilities.base64Decode(base64), mime, fileName);
    return folder.createFile(blob).getUrl();
  };
}
