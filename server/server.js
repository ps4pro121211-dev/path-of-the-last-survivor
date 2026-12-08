#!/usr/bin/env node
/**
 * เซิร์ฟเวอร์ในโรงงาน (Windows / Linux / Mac) — ใช้แทน Google Apps Script เพื่อความเร็ว
 *
 *  - ใช้ตรรกะชุดเดียวกับระบบบน Google (apps-script/Core.gs) และหน้าเว็บเดียวกัน (apps-script/Index.html)
 *  - เก็บข้อมูลในไฟล์ฐานข้อมูล SQLite: server/data/printtrack.db (ต้องใช้ Node.js 22.13 ขึ้นไป ไม่ต้องติดตั้งอะไรเพิ่ม)
 *  - สำรองข้อมูลทุกวันลงโฟลเดอร์ server/data/backups และ (ถ้าเชื่อมต่อไว้) ส่งสำเนาขึ้น Google Sheets
 *  - ไฟล์ PDF ใบสั่งงานเก็บที่ server/data/pdf
 *
 * เริ่มเซิร์ฟเวอร์:  node server.js            (พอร์ตตั้งได้ใน data/config.json หรือ PORT=8080)
 * ตัวเลือก:        DATA_DIR=โฟลเดอร์ข้อมูล    (ค่าเริ่มต้น server/data)
 */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); } catch (e) {
  console.error('ต้องใช้ Node.js เวอร์ชัน 22.13 ขึ้นไป (แนะนำรุ่น LTS ล่าสุดจาก https://nodejs.org) — เวอร์ชันที่ติดตั้งอยู่: ' + process.version);
  process.exit(1);
}

const ROOT = path.join(__dirname, '..');
const APPS = path.join(ROOT, 'apps-script');
const DATA = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const PDF_DIR = path.join(DATA, 'pdf');
const BACKUP_DIR = path.join(DATA, 'backups');
[DATA, PDF_DIR, BACKUP_DIR].forEach(d => fs.mkdirSync(d, { recursive: true }));

/* ===================== บันทึกการทำงาน (log) ===================== */
const LOG_FILE = path.join(DATA, 'server.log');
function log(...a) {
  const line = new Date().toISOString() + ' ' + a.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ');
  console.log(line);
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 5e6) fs.renameSync(LOG_FILE, LOG_FILE.replace(/\.log$/, '.old.log'));
    fs.appendFileSync(LOG_FILE, line + '\n');
  } catch (e) { /* ไม่ต้องหยุดเซิร์ฟเวอร์เพราะเขียน log ไม่ได้ */ }
}

/* ===================== ตั้งค่า ===================== */
const CONFIG_FILE = path.join(DATA, 'config.json');
const DEFAULT_CONFIG = {
  port: 8080,
  publicUrl: '',          // ลิงก์สำหรับใช้จากนอกโรงงาน เช่น https://print.example.com (ใช้แสดงผลเท่านั้น)
  bridgeUrl: '',          // URL เว็บแอป Apps Script (ลงท้าย /exec) สำหรับสำรองข้อมูลขึ้น Google Sheets
  bridgeKey: '',          // รหัสที่ได้จากการรันฟังก์ชัน setupServerBridge ใน Apps Script
  backupTime: '02:00',    // เวลาสำรองข้อมูลอัตโนมัติทุกวัน
  sheetsEveryMin: 60,     // ส่งข้อมูลขึ้น Google Sheets ทุกกี่นาที (เฉพาะเมื่อมีการบันทึกใหม่) · 0 = วันละครั้งตามเวลาสำรอง
  keepBackups: 30,        // เก็บไฟล์สำรองย้อนหลังกี่วัน
  platePort: 8080,        // ระบบเพลท (โฟลเดอร์ plate) เปิดที่พอร์ตเดิมของ PlateServer ด้วย — ลิงก์/บุ๊กมาร์กเดิมใช้ได้ต่อ · 0 = ไม่เปิดพอร์ตแยก
  plateToken: '',         // รหัสของระบบเพลท (เหมือน config.json ของ PlateServer) · ใช้จากนอกโรงงานผ่านลิงก์ https ต้องตั้งรหัสนี้
  plateDept: 'PLT'        // แผนกที่มีเมนู "บันทึก / อัปเดตเพลท"
};
function loadConfig() {
  let c = {};
  try { c = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch (e) { /* ใช้ค่าเริ่มต้น */ }
  c = Object.assign({}, DEFAULT_CONFIG, c);
  if (!fs.existsSync(CONFIG_FILE)) saveConfig(c);
  return c;
}
function saveConfig(c) { fs.writeFileSync(CONFIG_FILE, JSON.stringify(c, null, 2)); }
let config = loadConfig();
const PORT = Number(process.env.PORT) || Number(config.port) || 8080;

/* ===================== โหลดตรรกะระบบ (Core.gs) ===================== */
const ctx = { console };
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(APPS, 'Core.gs'), 'utf8'), ctx, { filename: 'Core.gs' });
const SCHEMA = ctx.SCHEMA;
const TABLES = Object.keys(SCHEMA);
const APP_VERSION = ctx.APP_VERSION;

/* ===================== ฐานข้อมูล ===================== */
const DB_FILE = path.join(DATA, 'printtrack.db');
const db = new DatabaseSync(DB_FILE);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;
  CREATE TABLE IF NOT EXISTS rows (rid INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT NOT NULL, data TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS rows_tbl ON rows(tbl);
  CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);`);
const Q = {
  all: db.prepare('SELECT rid, data FROM rows WHERE tbl = ? ORDER BY rid'),
  ins: db.prepare('INSERT INTO rows (tbl, data) VALUES (?, ?)'),
  upd: db.prepare('UPDATE rows SET data = ? WHERE rid = ?'),
  del: db.prepare('DELETE FROM rows WHERE rid = ?'),
  delTbl: db.prepare('DELETE FROM rows WHERE tbl = ?'),
  getSecret: db.prepare('SELECT value FROM secrets WHERE name = ?'),
  setSecret: db.prepare('INSERT INTO secrets (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value'),
  delSecret: db.prepare('DELETE FROM secrets WHERE name = ?'),
  getMeta: db.prepare('SELECT value FROM meta WHERE name = ?'),
  setMeta: db.prepare('INSERT INTO meta (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value')
};
function meta(name, value) {
  if (value === undefined) { const r = Q.getMeta.get(name); return r ? r.value : ''; }
  Q.setMeta.run(name, String(value));
}

/** ข้อมูลทั้งหมดอยู่ในหน่วยความจำ (อ่านเร็ว) และเขียนลง SQLite ทุกครั้งที่มีการเปลี่ยนแปลง */
const mem = {};
function loadTable(t) { mem[t] = Q.all.all(t).map(r => ({ rid: r.rid, data: JSON.parse(r.data) })); }
TABLES.forEach(loadTable);

function pick(t, o) {
  const c = {};
  SCHEMA[t].forEach(k => { c[k] = o[k] === undefined || o[k] === null ? '' : o[k]; });
  return c;
}
function replaceTable(t, list) {
  Q.delTbl.run(t);
  mem[t] = list.map(o => { const d = pick(t, o); return { rid: Number(Q.ins.run(t, JSON.stringify(d)).lastInsertRowid), data: d }; });
}

/**
 * ตัวเก็บข้อมูลสำหรับ 1 คำขอ — พฤติกรรมเหมือน SheetStore ของ Apps Script:
 * อ่านได้สำเนาของข้อมูล (แก้ไขสำเนาแล้วไม่กระทบข้อมูลจริงจนกว่าจะเรียก update)
 */
function RequestStore(touched) {
  const cache = {};
  this.read = function (t) {
    if (!SCHEMA[t]) throw new Error('Unknown table ' + t);
    if (!cache[t]) cache[t] = mem[t].map(r => Object.assign({}, r.data));
    return cache[t];
  };
  this.insert = function (t, o) {
    touched.add(t);
    const d = pick(t, o);
    const rid = Number(Q.ins.run(t, JSON.stringify(d)).lastInsertRowid);
    mem[t].push({ rid, data: d });
    const copy = Object.assign({}, o);
    if (cache[t]) cache[t].push(copy);
    return copy;
  };
  this.update = function (t, key, val, patch) {
    touched.add(t);
    const keys = Object.keys(patch);
    mem[t].forEach(r => {
      if (String(r.data[key]) !== String(val)) return;
      keys.forEach(k => { if (SCHEMA[t].indexOf(k) >= 0) r.data[k] = patch[k] === undefined || patch[k] === null ? '' : patch[k]; });
      Q.upd.run(JSON.stringify(r.data), r.rid);
    });
    if (cache[t]) cache[t].forEach(r => { if (String(r[key]) === String(val)) keys.forEach(k => { r[k] = patch[k]; }); });
  };
  this.remove = function (t, key, val) {
    touched.add(t);
    mem[t] = mem[t].filter(r => {
      if (String(r.data[key]) !== String(val)) return true;
      Q.del.run(r.rid); return false;
    });
    delete cache[t];
  };
  this.replaceAll = function (t, list) { touched.add(t); replaceTable(t, list); delete cache[t]; };
  this.uuid = () => crypto.randomUUID().replace(/-/g, '');
  this.hash = text => crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
  this.getSecret = name => { const r = Q.getSecret.get(name); return r ? r.value : ''; };
  this.setSecret = (name, value) => { if (value) Q.setSecret.run(name, String(value)); else Q.delSecret.run(name); };
  this.httpPost = (url, headers, body) => syncHttp({ url, method: 'POST', headers, body });
  this.saveFile = function (fileName, mime, base64) {
    const safe = String(fileName || 'file.pdf').replace(/[^\w.\-ก-๙]+/g, '_').slice(-80);
    const name = crypto.randomUUID().replace(/-/g, '').slice(0, 16) + '-' + safe;
    fs.writeFileSync(path.join(PDF_DIR, name), Buffer.from(String(base64), 'base64'));
    return '/files/' + encodeURIComponent(name);
  };
  /** อีเมลอัตโนมัติ — ส่งผ่านสะพาน Apps Script (MailApp ของบัญชี Google ที่ Deploy) */
  this.sendMail = function (to, cc, subject, html, attachment) {
    if (!config.bridgeUrl || !config.bridgeKey) throw new Error('ส่งอีเมลไม่ได้ — ต้องเชื่อมต่อ Google Sheets ก่อน (ตั้งค่า PDF / AI → เซิร์ฟเวอร์ในโรงงาน)');
    const r = syncHttp({ url: config.bridgeUrl, method: 'POST', body: { key: config.bridgeKey, action: 'mail', to, cc, subject, html, attachment } });
    let j; try { j = JSON.parse(r.text); } catch (e) { throw new Error('สะพาน Google Sheets ตอบกลับไม่ถูกต้อง (' + r.status + ')'); }
    if (!j.ok) throw new Error(j.error || 'ส่งอีเมลไม่ได้');
  };
  /** อ่านชีตแผนผลิตจาก Google Sheets ผ่านสะพาน Apps Script (ต้องตั้งค่าเชื่อมต่อก่อน) */
  this.readExternal = function (id, tab, cols) {
    if (!config.bridgeUrl || !config.bridgeKey) throw new Error('ยังไม่ได้เชื่อมต่อ Google Sheets — ตั้งค่าที่เมนู ตั้งค่า PDF / AI → เซิร์ฟเวอร์ในโรงงาน');
    const r = syncHttp({ url: config.bridgeUrl, method: 'POST', body: { key: config.bridgeKey, action: 'readExternal', id, tab, cols: cols || 30 } });
    let j; try { j = JSON.parse(r.text); } catch (e) { throw new Error('สะพาน Google Sheets ตอบกลับไม่ถูกต้อง (' + r.status + ')'); }
    if (!j.ok) throw new Error(j.error || 'อ่านชีตไม่ได้');
    return j.values;
  };
}

/** HTTP แบบรอผล (Core.gs เป็นโค้ดแบบ synchronous) — ใช้กับ AI และการอ่านชีตแผนผลิตเท่านั้น */
function syncHttp(req) {
  try {
    const out = execFileSync(process.execPath, [path.join(__dirname, 'http-helper.js')], { input: JSON.stringify(req), timeout: 120000, maxBuffer: 64e6 });
    return JSON.parse(out.toString('utf8'));
  } catch (e) { return { status: 0, text: String(e.message || e) }; }
}

/** เรียก API ของระบบ 1 ครั้ง (ทำในธุรกรรมเดียว ถ้าผิดพลาดจะยกเลิกทั้งหมด) */
function runApi(method, args, internal) {
  if (typeof method !== 'string' || (method.charAt(0) === '_' && !internal)) throw new Error('Unknown method');
  const touched = new Set();
  const core = ctx.createCore(new RequestStore(touched));
  if (typeof core[method] !== 'function') throw new Error('Unknown method: ' + method);
  db.exec('BEGIN');
  try {
    const result = core[method].apply(null, Array.isArray(args) ? args : []);
    db.exec('COMMIT');
    if ([...touched].some(t => t !== 'Sessions')) lastChange = Date.now();
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    touched.forEach(loadTable);
    throw e;
  }
}
function adminCheck(token) { runApi('listUsers', [token]); } // ไม่ใช่ admin จะเกิดข้อผิดพลาด

/* ===================== สำรองข้อมูล ===================== */
let lastChange = Date.now(); // เวลาที่ข้อมูลเปลี่ยนล่าสุด (ใช้ตัดสินว่าต้องส่งขึ้น Google Sheets หรือไม่)
const status = { lastLocal: meta('lastLocalBackup'), lastSheets: meta('lastSheetsBackup'), lastSheetsError: '' };
function today() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function localBackup(tag) {
  const name = 'printtrack-' + today() + (tag ? '-' + tag : '') + '.db';
  const file = path.join(BACKUP_DIR, name);
  if (fs.existsSync(file)) fs.unlinkSync(file);
  db.exec("VACUUM INTO '" + file.replace(/'/g, "''") + "'");
  status.lastLocal = new Date().toISOString(); meta('lastLocalBackup', status.lastLocal);
  // ลบไฟล์สำรองเก่า
  const files = fs.readdirSync(BACKUP_DIR).filter(f => /^printtrack-.*\.db$/.test(f)).sort();
  const keep = Math.max(3, Number(config.keepBackups) || 30);
  files.slice(0, Math.max(0, files.length - keep)).forEach(f => { try { fs.unlinkSync(path.join(BACKUP_DIR, f)); } catch (e) { } });
  log('สำรองข้อมูลในเครื่องแล้ว: ' + name);
  return name;
}
function exportTables() {
  const t = {};
  TABLES.filter(n => n !== 'Sessions').forEach(n => { t[n] = mem[n].map(r => r.data); });
  return t;
}
async function bridge(body) {
  if (!config.bridgeUrl || !config.bridgeKey) throw new Error('ยังไม่ได้ตั้งค่าการเชื่อมต่อ Google Sheets');
  const res = await fetch(config.bridgeUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ key: config.bridgeKey }, body)), redirect: 'follow' });
  const text = await res.text();
  let j; try { j = JSON.parse(text); } catch (e) { throw new Error('Apps Script ตอบกลับไม่ใช่ข้อมูล (' + res.status + ') — ตรวจสอบ URL ว่าเป็นเว็บแอปที่ Deploy แล้ว (ลงท้าย /exec) และอัปเดต Code.gs เป็นรุ่นล่าสุด'); }
  if (!j.ok) throw new Error(j.error || 'Apps Script แจ้งข้อผิดพลาด');
  return j;
}
async function sheetsBackup() {
  try {
    const r = await bridge({ action: 'backup', tables: exportTables(), publicUrl: config.publicUrl || '' });
    status.lastSheets = new Date().toISOString(); status.lastSheetsError = ''; meta('lastSheetsBackup', status.lastSheets);
    log('สำรองข้อมูลขึ้น Google Sheets แล้ว', r.rows || '');
    return r;
  } catch (e) { status.lastSheetsError = e.message; log('สำรองขึ้น Google Sheets ไม่สำเร็จ: ' + e.message); throw e; }
}
async function importFromSheets() {
  const r = await bridge({ action: 'export' });
  const tables = r.tables || {};
  if (!tables.Users || !tables.Users.length || !tables.Departments) throw new Error('ชีตยังไม่มีข้อมูล (ต้องรัน setup ใน Apps Script ก่อน)');
  localBackup('before-import');
  db.exec('BEGIN');
  try {
    TABLES.filter(n => n !== 'Sessions' && tables[n]).forEach(n => replaceTable(n, tables[n]));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); TABLES.forEach(loadTable); throw e; }
  const counts = {}; TABLES.forEach(n => { counts[n] = mem[n].length; });
  log('นำเข้าข้อมูลจาก Google Sheets แล้ว', counts);
  return counts;
}
// ตรวจทุก 10 นาที: ถึงเวลาสำรองของวันนี้แล้วแต่ยังไม่ได้สำรอง -> สำรอง
let backupRunning = false;
let mailBusy = false;
async function backupTick() {
  // อีเมลอัตโนมัติ: Core ตัดสินเองว่าถึงเวลาส่งหรือยัง (วันละครั้ง)
  if (!mailBusy && config.bridgeUrl && config.bridgeKey) {
    mailBusy = true;
    try { const r = runApi('_mailTick', [], true); if (r && r.length) log('อีเมลอัตโนมัติ: ' + r.join(' · ')); } catch (e) { log('อีเมลอัตโนมัติผิดพลาด: ' + e.message); }
    mailBusy = false;
  }
  if (backupRunning) return;
  // ส่งขึ้น Google Sheets ระหว่างวัน: ทุก N นาที เมื่อมีการบันทึกใหม่หลังส่งครั้งล่าสุด
  const every = Number(config.sheetsEveryMin) || 0;
  if (every > 0 && config.bridgeUrl && config.bridgeKey) {
    const last = status.lastSheets ? Date.parse(status.lastSheets) : 0;
    if (Date.now() - last >= every * 60e3 - 30e3 && lastChange > last) {
      backupRunning = true;
      await sheetsBackup().catch(() => { });
      backupRunning = false;
    }
  }
  const [hh, mm] = String(config.backupTime || '02:00').split(':').map(Number);
  const now = new Date();
  if (now.getHours() * 60 + now.getMinutes() < (hh || 0) * 60 + (mm || 0)) return;
  if (meta('lastAutoBackupDay') === today()) return;
  backupRunning = true;
  try {
    localBackup();
    meta('lastAutoBackupDay', today());
    if (config.bridgeUrl && config.bridgeKey) await sheetsBackup().catch(() => { });
  } catch (e) { log('สำรองข้อมูลอัตโนมัติผิดพลาด: ' + e.message); }
  backupRunning = false;
}

/* ===================== ข้อมูลเซิร์ฟเวอร์ (หน้า ตั้งค่า → เซิร์ฟเวอร์) ===================== */
function lanUrls() {
  const out = [];
  Object.values(os.networkInterfaces()).forEach(list => (list || []).forEach(a => {
    if (a.family === 'IPv4' && !a.internal) out.push('http://' + a.address + (PORT === 80 ? '' : ':' + PORT));
  }));
  return out;
}
function serverStatus() {
  let size = 0; ['', '-wal'].forEach(x => { try { size += fs.statSync(DB_FILE + x).size; } catch (e) { } });
  let pdfCount = 0; try { pdfCount = fs.readdirSync(PDF_DIR).length; } catch (e) { }
  const backups = fs.readdirSync(BACKUP_DIR).filter(f => /\.db$/.test(f)).sort().reverse();
  return {
    version: APP_VERSION, node: process.version, host: os.hostname(), lanUrls: lanUrls(), publicUrl: config.publicUrl,
    dbSize: size, pdfCount, jobs: mem.Jobs.length, users: mem.Users.length, logs: mem.Logs.length,
    backups: backups.slice(0, 10), backupDir: BACKUP_DIR, lastLocal: status.lastLocal, lastSheets: status.lastSheets, lastSheetsError: status.lastSheetsError,
    backupTime: config.backupTime, sheetsEveryMin: Number(config.sheetsEveryMin) || 0, lastChange: new Date(lastChange).toISOString(), bridgeUrl: config.bridgeUrl, bridgeKeySet: !!config.bridgeKey, startedAt
  };
}
/** คำสั่งของเซิร์ฟเวอร์ (admin เท่านั้น) — ไม่ได้อยู่ใน Core.gs */
const SERVER_METHODS = {
  serverStatus: async (token) => { adminCheck(token); return serverStatus(); },
  serverSaveConfig: async (token, c) => {
    adminCheck(token);
    c = c || {};
    if (c.bridgeUrl !== undefined) {
      const u = String(c.bridgeUrl).trim();
      if (u && !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u)) throw new Error('URL ต้องเป็นเว็บแอป Apps Script รูปแบบ https://script.google.com/macros/s/…/exec');
      config.bridgeUrl = u;
    }
    if (c.bridgeKey !== undefined && String(c.bridgeKey).trim()) config.bridgeKey = String(c.bridgeKey).trim();
    if (c.clearBridge) { config.bridgeUrl = ''; config.bridgeKey = ''; }
    if (c.publicUrl !== undefined) config.publicUrl = String(c.publicUrl).trim();
    if (c.backupTime !== undefined && /^\d{1,2}:\d{2}$/.test(String(c.backupTime))) config.backupTime = String(c.backupTime);
    if (c.sheetsEveryMin !== undefined && [0, 15, 30, 60, 120, 240].indexOf(Number(c.sheetsEveryMin)) >= 0) config.sheetsEveryMin = Number(c.sheetsEveryMin);
    saveConfig(config);
    return serverStatus();
  },
  serverTestBridge: async (token) => { adminCheck(token); const r = await bridge({ action: 'ping' }); return r; },
  serverBackupNow: async (token) => {
    adminCheck(token);
    const name = localBackup('manual');
    let sheets = null, sheetsError = '';
    if (config.bridgeUrl && config.bridgeKey) { try { sheets = await sheetsBackup(); } catch (e) { sheetsError = e.message; } }
    return { local: name, sheets: !!sheets, sheetsError, status: serverStatus() };
  },
  serverImportSheets: async (token) => { adminCheck(token); return { counts: await importFromSheets(), status: serverStatus() }; }
};

/* ===================== กันเดารหัสผ่าน ===================== */
const fails = new Map();
/** IP จริงของผู้ใช้: เชื่อหัว cf-connecting-ip / x-forwarded-for เฉพาะคำขอที่มาจากเครื่องนี้เอง (cloudflared) — กันปลอมหัวเพื่อเลี่ยงการล็อก */
function ipOf(req) {
  const sock = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  const local = sock === '::1' || /^127\./.test(sock);
  return String((local && (req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0])) || sock).trim();
}
function loginBlocked(ip, max) {
  const f = fails.get(ip);
  if (!f) return false;
  if (Date.now() - f.first > 15 * 60e3) { fails.delete(ip); return false; }
  return f.n >= (max || 10);
}
function loginFailed(ip) {
  const f = fails.get(ip);
  if (!f || Date.now() - f.first > 15 * 60e3) fails.set(ip, { n: 1, first: Date.now() }); else f.n++;
}

/* ===================== หน้าเว็บ ===================== */
let page = null, pageMtime = 0, pagePlate = false;
function indexHtml() {
  const f = path.join(APPS, 'Index.html');
  const m = fs.statSync(f).mtimeMs;
  if (!page || m !== pageMtime || pagePlate !== plateOn()) {
    const html = fs.readFileSync(f, 'utf8').replace('<!--DEMO_BACKEND-->', () => '<script>window.SERVER_API = "api";' + (plateOn() ? 'window.PLATE_URL = "plate/";window.PLATE_DEPT = ' + JSON.stringify(String(config.plateDept || 'PLT')) + ';' : '') + '</script>');
    pagePlate = plateOn();
    page = { raw: Buffer.from(html), gz: zlib.gzipSync(html), etag: '"' + crypto.createHash('md5').update(html).digest('hex') + '"' };
    pageMtime = m;
  }
  return page;
}
function send(req, res, code, body, type, extra) {
  const headers = Object.assign({ 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' }, extra || {});
  let buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  if (buf.length > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] || '') && !/pdf/.test(type)) { buf = zlib.gzipSync(buf); headers['Content-Encoding'] = 'gzip'; }
  headers['Content-Length'] = buf.length;
  res.writeHead(code, headers);
  res.end(req.method === 'HEAD' ? undefined : buf);
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limit) { reject(new Error('ข้อมูลใหญ่เกินไป')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/* ===================== ระบบเพลท (PlateServer) — รันในเซิร์ฟเวอร์เดียวกัน =====================
 *  วางหน้าเว็บระบบเพลทไว้ที่โฟลเดอร์ plate/index.html (ข้างโฟลเดอร์ server) แล้วเปิดเซิร์ฟเวอร์ใหม่
 *  - หน้าเว็บ: http://เครื่อง:พอร์ต/plate/  และพอร์ตเดิมของ PlateServer (platePort, ค่าเริ่มต้น 8080) ที่ /
 *  - API เดิมของ PlateServer: GET /api/ping · GET/POST /api/data?key=  (ข้อมูล 1 ไฟล์ JSON ต่อ 1 key)
 *  - ข้อมูลอยู่ที่ data/plate/data · สำรองรายวันที่ data/plate/backup/YYYY-MM-DD (เก็บ 60 วัน)
 */
const PLATE_WEB = path.resolve(process.env.PLATE_DIR || path.join(ROOT, 'plate'));
const PLATE_DATA = path.join(DATA, 'plate', 'data');
const PLATE_BACKUP = path.join(DATA, 'plate', 'backup');
const PLATE_KEY = /^[A-Za-z0-9_\-]{1,64}$/;
function plateOn() { return fs.existsSync(path.join(PLATE_WEB, 'index.html')); }
function plateDay() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function plateCleanup() {
  try {
    fs.readdirSync(PLATE_BACKUP).forEach(n => { const f = path.join(PLATE_BACKUP, n); if (/^\d{4}-\d\d-\d\d$/.test(n) && Date.now() - fs.statSync(f).mtimeMs > 60 * 864e5) fs.rmSync(f, { recursive: true, force: true }); });
  } catch (e) { /* ยังไม่มีโฟลเดอร์สำรอง */ }
}
function plateWrite(key, text) {
  fs.mkdirSync(PLATE_DATA, { recursive: true });
  const f = path.join(PLATE_DATA, key + '.json');
  if (fs.existsSync(f)) {
    const bdir = path.join(PLATE_BACKUP, plateDay()), bf = path.join(bdir, key + '.json');
    if (!fs.existsSync(bf)) { fs.mkdirSync(bdir, { recursive: true }); fs.copyFileSync(f, bf); }
  }
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, f);
}
function safeEq(a, b) { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && crypto.timingSafeEqual(a, b); }
function isLanIp(ip) {
  ip = String(ip || '').replace(/^::ffff:/, '');
  return ip === '::1' || /^127\./.test(ip) || /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip) || /^169\.254\./.test(ip) || /^f[cd]|^fe80/i.test(ip);
}
/** หน้าเว็บอื่น (เว็บแปลกๆ ที่พนักงานเปิดในเครื่องโรงงาน) ห้ามอ่าน/เขียนข้อมูลเพลท: อนุญาตเฉพาะหน้าระบบเพลทเอง (ต้นทางเดียวกัน) หรือที่ตั้งใน config.plateOrigins */
function plateCors(extra, origin) {
  const o = origin ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' } : {};
  return Object.assign(o, { 'Cache-Control': 'no-store' }, extra || {});
}
function hostOnly(h) { return String(h || '').toLowerCase().replace(/^\[|\](:\d+)?$/g, '').replace(/:\d+$/, ''); }
function plateOriginOk(req) {
  const origin = String(req.headers.origin || '');
  if (!origin) return true; // แอป/สคริปต์ที่ไม่ใช่เบราว์เซอร์
  const allow = [].concat(config.plateOrigins || []).map(String);
  if (allow.indexOf(origin) >= 0) return true;
  try { return hostOnly(new URL(origin).host) === hostOnly(req.headers.host); } catch (e) { return false; }
}
/** กัน DNS rebinding: ในวง LAN ต้องเข้าด้วย IP / ชื่อเครื่อง (ไม่มีจุด) / ชื่อ .local .lan .home .internal หรือชื่อที่ตั้งใน config.plateHosts */
function plateHostOk(req) {
  const h = hostOnly(req.headers.host);
  if (!h || /^[\d.]+$/.test(h) || h.indexOf(':') >= 0 || h.indexOf('.') < 0 || /\.(local|lan|home|internal|corp|localdomain|home\.arpa)$/.test(h)) return true;
  return [].concat(config.plateHosts || []).map(x => String(x).toLowerCase()).indexOf(h) >= 0;
}
let platePage = null, platePageMtime = 0;
function plateIndex() {
  const f = path.join(PLATE_WEB, 'index.html'), m = fs.statSync(f).mtimeMs;
  if (!platePage || m !== platePageMtime) { platePage = fs.readFileSync(f); platePageMtime = m; }
  return platePage;
}
/** คืน true ถ้าเป็นคำขอของระบบเพลท (atRoot = พอร์ตเดิมของ PlateServer → หน้าแรกคือระบบเพลท) */
async function plateHandle(req, res, url, atRoot) {
  const p = url.pathname.replace(/\/+$/, '') || '/';
  if (!plateOn()) return false;
  if ((req.method === 'GET' || req.method === 'HEAD') && ((atRoot && (p === '/' || p === '/index.html')) || p === '/plate' || p === '/plate/index.html')) {
    if (p === '/plate' && !/\/$/.test(url.pathname)) { res.writeHead(302, { Location: '/plate/' }); res.end(); return true; }
    send(req, res, 200, plateIndex(), 'text/html; charset=utf-8', { 'Cache-Control': 'no-cache' });
    return true;
  }
  if (p !== '/api/ping' && p !== '/api/data') return false;
  const external = !!(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for']) || !isLanIp(req.socket.remoteAddress);
  const ro = String(req.headers.origin || ''), cors = x => plateCors(x, ro);
  if (!plateOriginOk(req) || (!external && !plateHostOk(req))) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: 'ไม่อนุญาตให้หน้าเว็บอื่นเข้าถึงข้อมูลเพลท — ถ้าต้องเปิดจากที่อยู่อื่น ให้เพิ่มใน config.json: plateOrigins / plateHosts' }));
    return true;
  }
  if (req.method === 'OPTIONS') { res.writeHead(204, cors()); res.end(); return true; }
  const token = String(config.plateToken || '');
  if (p === '/api/ping') {
    send(req, res, 200, JSON.stringify({ ok: true, server: 'plate-local', version: 1, computer: os.hostname(), tokenRequired: !!token }), 'application/json; charset=utf-8', cors());
    return true;
  }
  // ผ่านลิงก์ภายนอก (Cloudflare Tunnel) หรือมาจากนอกวง LAN → ต้องมีรหัส
  const bad = msg => send(req, res, 403, JSON.stringify({ error: msg }), 'application/json; charset=utf-8', cors());
  if (external && !token) { bad('ระบบเพลทใช้ได้เฉพาะในโรงงาน — ถ้าจะใช้จากภายนอก ให้ตั้ง plateToken ใน data/config.json'); return true; }
  if (token && !safeEq(url.searchParams.get('token') || '', token)) { bad('Token ไม่ถูกต้อง'); return true; }
  const key = String(url.searchParams.get('key') || '');
  if (!PLATE_KEY.test(key)) { send(req, res, 400, '{"error":"invalid key"}', 'application/json', cors()); return true; }
  if (req.method === 'GET') {
    const f = path.join(PLATE_DATA, key + '.json');
    send(req, res, 200, fs.existsSync(f) ? fs.readFileSync(f) : 'null', 'application/json; charset=utf-8', cors());
    return true;
  }
  if (req.method === 'POST') {
    const body = await readBody(req, 60e6), t = body.trimStart();
    if (!(t[0] === '[' || t[0] === '{' || t === 'null')) { send(req, res, 400, '{"error":"body must be JSON"}', 'application/json', cors()); return true; }
    plateWrite(key, body);
    send(req, res, 200, '{"ok":true}', 'application/json', cors());
    return true;
  }
  return false;
}

const startedAt = new Date().toISOString();
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (await plateHandle(req, res, url, false)) return;
    if ((req.method === 'GET' || req.method === 'HEAD') && (url.pathname === '/' || url.pathname === '/index.html')) {
      const p = indexHtml();
      if (req.headers['if-none-match'] === p.etag) { res.writeHead(304, { ETag: p.etag }); return res.end(); }
      const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
      const buf = gz ? p.gz : p.raw;
      res.writeHead(200, Object.assign({ 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': buf.length, ETag: p.etag, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'SAMEORIGIN' }, gz ? { 'Content-Encoding': 'gzip' } : {}));
      return res.end(req.method === 'HEAD' ? undefined : buf);
    }
    if (req.method === 'GET' && url.pathname.indexOf('/files/') === 0) {
      const name = decodeURIComponent(url.pathname.slice(7));
      if (!/^[0-9a-f]{16}-[^/\\]+$/.test(name)) return send(req, res, 404, 'not found', 'text/plain');
      const f = path.join(PDF_DIR, name);
      if (!fs.existsSync(f)) return send(req, res, 404, 'not found', 'text/plain');
      return send(req, res, 200, fs.readFileSync(f), 'application/pdf', { 'Content-Disposition': 'inline', 'Cache-Control': 'private, max-age=86400' });
    }
    if (req.method === 'GET' && url.pathname === '/health') return send(req, res, 200, JSON.stringify({ ok: true, version: APP_VERSION }), 'application/json');
    if (req.method === 'POST' && url.pathname === '/api') {
      let method = '';
      try {
        const body = JSON.parse(await readBody(req, 40e6) || '{}');
        method = String(body.method || ''); const args = Array.isArray(body.args) ? body.args : [];
        const ip = ipOf(req);
        const ukey = method === 'login' ? 'u:' + String(args[0] || '').toLowerCase().slice(0, 40) : '';
        // ล็อกตาม IP (10 ครั้ง) และตามชื่อผู้ใช้ (30 ครั้ง — กันเดารหัสจากหลายเครื่อง)
        if (method === 'login' && (loginBlocked(ip) || loginBlocked(ukey, 30))) throw new Error('ใส่รหัสผ่านผิดหลายครั้งเกินไป กรุณารอ 15 นาทีแล้วลองใหม่');
        let result;
        if (SERVER_METHODS[method]) result = await SERVER_METHODS[method].apply(null, args);
        else {
          try { result = runApi(method, args); } catch (e) { if (method === 'login' && /ไม่ถูกต้อง/.test(e.message)) { loginFailed(ip); loginFailed(ukey); } throw e; }
          if (method === 'login') { fails.delete(ip); fails.delete(ukey); }
        }
        return send(req, res, 200, JSON.stringify({ ok: true, result: result === undefined ? null : result }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
      } catch (e) {
        const msg = (e && e.message) || String(e);
        if (!/SESSION_EXPIRED|ไม่ถูกต้อง|กรุณา|ไม่พบ|ไม่ได้|ต้อง|รอ|มีอยู่แล้ว|ซ้ำ/.test(msg)) log('API ' + method + ' error: ' + ((e && e.stack) || msg));
        return send(req, res, 200, JSON.stringify({ ok: false, error: msg }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
      }
    }
    if (req.method === 'GET' && url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
    send(req, res, 404, 'not found', 'text/plain');
  } catch (e) {
    log('HTTP error: ' + ((e && e.stack) || e));
    if (!res.headersSent) send(req, res, 500, 'server error', 'text/plain'); else res.end();
  }
});

process.on('uncaughtException', e => log('uncaughtException: ' + ((e && e.stack) || e)));
process.on('unhandledRejection', e => log('unhandledRejection: ' + ((e && e.stack) || e)));

// เตรียมข้อมูลเริ่มต้น (แผนก เครื่องจักร ผู้ดูแลระบบ) ตั้งแต่เปิดเซิร์ฟเวอร์
(function seed() {
  const touched = new Set();
  db.exec('BEGIN');
  try { ctx.createCore(new RequestStore(touched))._setup(); db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); touched.forEach(loadTable); log('setup error: ' + e.message); }
})();

server.listen(PORT, '0.0.0.0', () => {
  log('ระบบติดตามงานพิมพ์ เวอร์ชัน ' + APP_VERSION + ' เปิดแล้ว — พอร์ต ' + PORT);
  log('เปิดในเครื่องนี้: http://localhost:' + PORT);
  lanUrls().forEach(u => log('เปิดจากมือถือ/คอมใน Wi-Fi เดียวกัน: ' + u));
  if (config.publicUrl) log('ลิงก์ภายนอก: ' + config.publicUrl);
  log('ข้อมูลอยู่ที่: ' + DATA);
});
server.on('error', e => {
  if (e.code === 'EADDRINUSE') log('พอร์ต ' + PORT + ' ถูกใช้อยู่ — เซิร์ฟเวอร์อาจเปิดอยู่แล้ว หรือเปลี่ยน port ใน ' + CONFIG_FILE);
  else log('server error: ' + e.message);
  process.exit(1);
});
// ระบบเพลท: เปิดพอร์ตเดิมของ PlateServer ด้วย (หน้าแรก = ระบบเพลท) ลิงก์ http://เครื่อง:8080/ ที่แผนกเพลทใช้อยู่ใช้ได้ต่อ
const PLATE_PORT = Number(config.platePort) || 0;
if (plateOn()) {
  plateCleanup(); setInterval(plateCleanup, 864e5).unref();
  log('ระบบเพลท: เปิดที่ /plate/ ของพอร์ต ' + PORT + ' · ข้อมูลอยู่ที่ ' + PLATE_DATA);
  if (PLATE_PORT && PLATE_PORT !== PORT) {
    const ps = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://x');
      try {
        if (await plateHandle(req, res, url, true)) return;
        if (req.method === 'GET' && url.pathname === '/health') return send(req, res, 200, JSON.stringify({ ok: true, plate: true, version: APP_VERSION }), 'application/json');
        send(req, res, 404, 'not found', 'text/plain');
      } catch (e) { log('plate HTTP error: ' + ((e && e.stack) || e)); if (!res.headersSent) send(req, res, 500, 'server error', 'text/plain'); else res.end(); }
    });
    ps.on('error', e => log('ระบบเพลท: เปิดพอร์ต ' + PLATE_PORT + ' ไม่ได้ (' + e.code + ') — PlateServer ตัวเดิมอาจยังเปิดอยู่ · ใช้ที่ /plate/ ของพอร์ต ' + PORT + ' แทนได้'));
    ps.listen(PLATE_PORT, '0.0.0.0', () => log('ระบบเพลท: เปิดที่พอร์ตเดิม ' + PLATE_PORT + ' ด้วย (http://localhost:' + PLATE_PORT + ')'));
  }
}
setInterval(backupTick, 5 * 60e3).unref();
setTimeout(backupTick, 30e3).unref();
function shutdown() { try { db.close(); } catch (e) { } process.exit(0); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
