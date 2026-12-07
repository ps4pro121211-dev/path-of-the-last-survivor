#!/usr/bin/env node
/**
 * ทดสอบเซิร์ฟเวอร์ในโรงงาน (server/server.js) + สะพาน Google Sheets (doPost ใน Code.gs)
 *   node tools/test-server.js
 * - เปิดเซิร์ฟเวอร์จริงในโฟลเดอร์ข้อมูลชั่วคราว
 * - จำลอง Apps Script: รัน doPost() จาก Code.gs จริง แต่เก็บข้อมูลในหน่วยความจำแทน Google Sheets
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const http = require('http');
const zlib = require('zlib');
const assert = require('assert');
const crypto = require('crypto');
const { spawn } = require('child_process');
const root = path.join(__dirname, '..');

/* ---------- จำลอง Apps Script (สะพาน) ---------- */
const props = {};
const sheet = {}; // ตารางในชีตจำลอง
const gas = {
  console,
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] || null, setProperty: (k, v) => { props[k] = v; }, deleteProperty: k => { delete props[k]; } }) },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ setMimeType: () => ({ text: t }) }) },
  LockService: { getScriptLock: () => ({ waitLock() { }, releaseLock() { } }) },
  SpreadsheetApp: { flush() { } },
  Utilities: { getUuid: () => crypto.randomUUID() },
  Logger: { log() { } },
  HtmlService: { createHtmlOutput: h => ({ html: h, setTitle() { return this; }, addMetaTag() { return this; } }) }
};
vm.createContext(gas);
vm.runInContext(fs.readFileSync(path.join(root, 'apps-script/Core.gs'), 'utf8'), gas);
vm.runInContext(fs.readFileSync(path.join(root, 'apps-script/Code.gs'), 'utf8'), gas);
gas.getSpreadsheet_ = () => ({ getName: () => 'ชีตทดสอบ' });
gas.SheetStore = function () {
  this.read = t => (sheet[t] || []).map((r, i) => Object.assign({ _row: i + 2 }, r));
  this.replaceAll = (t, list) => { sheet[t] = list.map(o => { const c = {}; gas.SCHEMA[t].forEach(k => { c[k] = o[k] === undefined ? '' : String(o[k]); }); return c; }); };
  this.readExternal = (id, tab) => (id === 'PLAN' && tab === 'ตั้งค่าเครื่อง' ? [['x']] : null);
};
const replies = {};
const bridgeSrv = http.createServer((req, res) => {
  let b = ''; req.on('data', c => { b += c; }); req.on('end', () => {
    // Apps Script ตอบ 302 ไปหน้าอื่นก่อน — จำลองให้ fetch ต้องตามไป
    if (req.url === '/exec') { const id = crypto.randomUUID(); replies[id] = gas.doPost({ postData: { contents: b } }).text; res.writeHead(302, { Location: '/echo?id=' + id }); return res.end(); }
    const u = new URL(req.url, 'http://x');
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(replies[u.searchParams.get('id')]);
  });
});

/* ---------- ตัวช่วย ---------- */
let n = 0;
async function t(name, fn) { await fn(); n++; console.log('✓', name); }
let PORT, base, proc;
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'printtrack-'));
const PLATE = fs.mkdtempSync(path.join(os.tmpdir(), 'plate-'));
fs.writeFileSync(path.join(PLATE, 'index.html'), '<!DOCTYPE html><title>PLATE-TEST</title>');
function startServer() {
  return new Promise((resolve, reject) => {
    proc = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(root, 'server/server.js')], { env: Object.assign({}, process.env, { DATA_DIR: DATA, PORT: String(PORT), PLATE_DIR: PLATE }), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    proc.stdout.on('data', d => { out += d; if (/เปิดแล้ว/.test(out)) resolve(); });
    proc.stderr.on('data', d => { out += d; });
    proc.on('exit', c => reject(new Error('server exited ' + c + '\n' + out)));
    setTimeout(() => reject(new Error('timeout\n' + out)), 15000);
  });
}
function stopServer() { return new Promise(r => { proc.removeAllListeners('exit'); proc.on('exit', r); proc.kill('SIGTERM'); }); }
async function api(method, ...args) {
  const r = await fetch(base + '/api', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ method, args }) });
  const j = await r.json();
  if (!j.ok) throw new Error(j.error);
  return j.result;
}

(async () => {
  await new Promise(r => bridgeSrv.listen(0, '127.0.0.1', r));
  const bridgeUrl = 'http://127.0.0.1:' + bridgeSrv.address().port + '/exec';
  PORT = 20000 + Math.floor(Math.random() * 20000);
  base = 'http://127.0.0.1:' + PORT;
  fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify({ platePort: PORT + 1 }));
  try {
    await startServer();
    let tok;
    await t('หน้าเว็บ: ใส่ SERVER_API + บีบอัด gzip + ETag', async () => {
      const r = await new Promise(res => http.get(base + '/', { headers: { 'Accept-Encoding': 'gzip' } }, res));
      assert.strictEqual(r.headers['content-encoding'], 'gzip');
      const chunks = []; for await (const c of r) chunks.push(c);
      const html = zlib.gunzipSync(Buffer.concat(chunks)).toString();
      assert.ok(html.includes('window.SERVER_API = "api"') && !html.includes('<!--DEMO_BACKEND-->'));
      const r2 = await fetch(base + '/', { headers: { 'If-None-Match': r.headers.etag } });
      assert.strictEqual(r2.status, 304);
    });
    await t('ข้อมูลเริ่มต้น + เข้าสู่ระบบ admin (เลือกแผนก)', async () => {
      const info = await api('registerInfo');
      assert.ok(info.departments.length >= 20);
      tok = (await api('login', 'admin', 'admin1234', 'PPC')).token;
      assert.ok(tok);
      const b = await api('bootstrap', tok);
      assert.strictEqual(b.appVersion, gas.APP_VERSION);
    });
    await t('ระบบเพลทรันในเซิร์ฟเวอร์เดียวกัน: /plate/ + พอร์ตเดิม + API เดิมของ PlateServer + เมนูเฉพาะแผนกเพลท', async () => {
      assert.match(await (await fetch(base + '/plate/')).text(), /PLATE-TEST/);
      const pb = 'http://127.0.0.1:' + (PORT + 1);
      await new Promise(r => setTimeout(r, 200));
      assert.match(await (await fetch(pb + '/')).text(), /PLATE-TEST/);
      const ping = await (await fetch(base + '/api/ping')).json();
      assert.deepStrictEqual([ping.server, ping.tokenRequired], ['plate-local', false]);
      assert.deepStrictEqual(await (await fetch(pb + '/api/data?key=controlSheets', { method: 'POST', body: JSON.stringify([{ id: 1 }]) })).json(), { ok: true });
      assert.deepStrictEqual(await (await fetch(base + '/api/data?key=controlSheets')).json(), [{ id: 1 }]);
      assert.strictEqual(await (await fetch(base + '/api/data?key=nothing')).text(), 'null');
      assert.strictEqual((await fetch(base + '/api/data?key=..%2Fconfig')).status, 400);
      assert.strictEqual((await fetch(base + '/api/data?key=x', { headers: { 'cf-connecting-ip': '1.2.3.4' } })).status, 403, 'ผ่านลิงก์ภายนอกต้องมีรหัส');
      assert.ok(fs.existsSync(path.join(DATA, 'plate', 'data', 'controlSheets.json')));
      // หน้าเว็บอื่นห้ามอ่าน/เขียนข้อมูลเพลท (CSRF) · ชื่อโดเมนแปลกที่ชี้มาเครื่องนี้ห้ามใช้ (DNS rebinding)
      const raw = (pth, method, headers, body) => new Promise((ok, no) => { const q = http.request(base + pth, { method, headers }, r => { let b = ''; r.on('data', c => b += c); r.on('end', () => ok({ status: r.statusCode, h: r.headers, b })); }); q.on('error', no); q.end(body); });
      let r = await raw('/api/data?key=controlSheets', 'POST', { Origin: 'http://evil.example', 'Content-Type': 'text/plain' }, '[]');
      assert.strictEqual(r.status, 403, 'POST จากเว็บอื่นต้องถูกปฏิเสธ');
      assert.deepStrictEqual(await (await fetch(base + '/api/data?key=controlSheets')).json(), [{ id: 1 }], 'ข้อมูลต้องไม่ถูกเขียนทับ');
      r = await raw('/api/data?key=controlSheets', 'GET', { Host: 'evil.example:' + PORT });
      assert.strictEqual(r.status, 403, 'DNS rebinding');
      r = await raw('/api/data?key=controlSheets', 'GET', { Origin: 'http://127.0.0.1:' + PORT });
      assert.deepStrictEqual([r.status, r.h['access-control-allow-origin']], [200, 'http://127.0.0.1:' + PORT], 'หน้าระบบเพลทเอง (ต้นทางเดียวกัน) ใช้ได้');
      r = await raw('/api/data?key=controlSheets', 'GET', { Host: 'plate-pc:' + PORT });
      assert.strictEqual(r.status, 200, 'ชื่อเครื่องในวง LAN ใช้ได้');
      const html = await (await fetch(base + '/')).text();
      assert.ok(html.includes('window.PLATE_URL = "plate/"') && html.includes('window.PLATE_DEPT = "PLT"'));
    });
    let jobId;
    await t('เปิดงานพร้อม PDF -> เก็บไฟล์ในเครื่อง + เปิดดูได้', async () => {
      const pdf = Buffer.from('%PDF-1.4 test');
      const j = await api('saveJob', tok, { jobNo: 'S-001', jobName: 'ทดสอบเซิร์ฟเวอร์', qty: 500, pdfBase64: pdf.toString('base64') }, [{ seq: 1, dept: 'PRN', targetQty: 500 }]);
      jobId = j.jobId;
      assert.ok(/^\/files\/[0-9a-f]{16}-S-001\.pdf$/.test(j.pdfUrl), j.pdfUrl);
      const f = await fetch(base + j.pdfUrl);
      assert.strictEqual(f.headers.get('content-type'), 'application/pdf');
      assert.strictEqual(Buffer.from(await f.arrayBuffer()).toString(), '%PDF-1.4 test');
      assert.strictEqual((await fetch(base + '/files/..%2Fconfig.json')).status, 404);
    });
    await t('ข้อผิดพลาดยกเลิกทั้งธุรกรรม (ข้อมูลไม่ค้างครึ่งๆ)', async () => {
      await assert.rejects(api('saveJob', tok, { jobNo: '', jobName: '' }, []), /กรุณากรอก/);
      await assert.rejects(api('_setup'), /Unknown method/);
      await assert.rejects(api('serverStatus', 'bad-token'), /SESSION_EXPIRED|เข้าสู่ระบบ/);
    });
    await t('ข้อมูลยังอยู่หลังรีสตาร์ตเซิร์ฟเวอร์', async () => {
      await stopServer(); await startServer();
      const j = await api('getJob', tok, jobId);
      assert.strictEqual(j.jobName, 'ทดสอบเซิร์ฟเวอร์');
      assert.strictEqual(j.steps[0].dept, 'PRN');
    });
    await t('กันเดารหัสผ่าน: ผิด 10 ครั้งถูกล็อก 15 นาที', async () => {
      for (let i = 0; i < 10; i++) await assert.rejects(api('login', 'admin', 'wrong' + i), /ไม่ถูกต้อง/);
      await assert.rejects(api('login', 'admin', 'admin1234'), /รอ 15 นาที/);
    });
    await t('หน้าเซิร์ฟเวอร์: สถานะ + สำรองข้อมูลในเครื่อง (admin เท่านั้น)', async () => {
      const st = await api('serverStatus', tok);
      assert.strictEqual(st.jobs, 1);
      assert.ok(st.dbSize > 0 && Array.isArray(st.lanUrls));
      const r = await api('serverBackupNow', tok);
      assert.ok(/printtrack-\d{4}-\d\d-\d\d-manual\.db/.test(r.local));
      assert.ok(fs.existsSync(path.join(DATA, 'backups', r.local)));
      await assert.rejects(api('serverSaveConfig', tok, { bridgeUrl: 'http://evil.example/exec' }), /script\.google\.com/);
    });
    await t('สะพาน Google Sheets: ต้องมี key ถูกต้อง', async () => {
      // ตั้งค่าตรงในไฟล์ (URL ทดสอบไม่ใช่ script.google.com)
      gas.setupServerBridge();
      await stopServer();
      const cfg = JSON.parse(fs.readFileSync(path.join(DATA, 'config.json'), 'utf8'));
      fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify(Object.assign(cfg, { bridgeUrl, bridgeKey: 'wrong', publicUrl: 'https://print.example.com' })));
      await startServer();
      tok = (await api('login', 'admin', 'admin1234')).token;
      await assert.rejects(api('serverTestBridge', tok), /BRIDGE_KEY ไม่ถูกต้อง/);
      await api('serverSaveConfig', tok, { bridgeKey: props.BRIDGE_KEY });
      const p = await api('serverTestBridge', tok);
      assert.strictEqual(p.sheet, 'ชีตทดสอบ');
    });
    await t('สำรองขึ้น Google Sheets -> ข้อมูลในชีตครบ + ลิงก์เดิมแจ้งย้ายระบบ', async () => {
      const r = await api('serverBackupNow', tok);
      assert.strictEqual(r.sheets, true, r.sheetsError);
      assert.ok(sheet.Jobs.some(j => j.jobName === 'ทดสอบเซิร์ฟเวอร์'));
      assert.ok(sheet.Users.some(u => u.username === 'admin'));
      assert.ok(!sheet.Sessions, 'ไม่ส่ง session token ขึ้นชีต');
      assert.strictEqual(props.MOVED_TO, 'https://print.example.com');
      assert.ok(gas.doGet().html.includes('https://print.example.com'));
      assert.throws(() => gas.api('registerInfo', []), /ย้ายไปใช้เซิร์ฟเวอร์/);
    });
    await t('ย้ายข้อมูลจาก Google Sheets มาเซิร์ฟเวอร์ (รหัสผ่านเดิมใช้ได้ + สำรองก่อนย้าย)', async () => {
      // จำลองว่าในชีตมีงานที่สร้างจากระบบบน Google (ค่าในชีตเป็นข้อความทั้งหมด)
      sheet.Jobs.push(Object.assign({}, sheet.Jobs[0], { jobId: 'gasjob1', jobNo: 'G-777', jobName: 'งานจากชีต', qty: '1200' }));
      sheet.Steps.push(Object.assign({}, sheet.Steps[0], { stepId: 'gasstep1', jobId: 'gasjob1', targetQty: '1200', goodQty: '300' }));
      const r = await api('serverImportSheets', tok);
      assert.strictEqual(r.counts.Jobs, 2);
      assert.ok(r.status.backups.some(f => /before-import/.test(f)));
      const tk = (await api('login', 'admin', 'admin1234')).token;
      const j = await api('getJob', tk, 'gasjob1');
      assert.strictEqual(j.jobNo, 'G-777');
      assert.strictEqual(Number(j.steps[0].goodQty), 300);
      // อ่านชีตแผนผลิตผ่านสะพาน (นำเข้าเครื่องจักร) — ชีตจำลองไม่มีแท็บครบ จึงต้องแจ้งข้อผิดพลาดของ Core ไม่ใช่ข้อผิดพลาดการเชื่อมต่อ
      await assert.rejects(api('importFactory', tk, 'https://docs.google.com/spreadsheets/d/PLAN/edit'), e => !/เชื่อมต่อ|ยังไม่ได้/.test(e.message));
    });
  } finally {
    if (proc) await stopServer().catch(() => { });
    bridgeSrv.close();
    if (process.exitCode || process.env.KEEP) console.log(fs.readFileSync(path.join(DATA, 'server.log'), 'utf8').split('\n').slice(-15).join('\n'));
    fs.rmSync(DATA, { recursive: true, force: true });
    fs.rmSync(PLATE, { recursive: true, force: true });
  }
  console.log(`\nผ่านทั้งหมด ${n} ชุดทดสอบ (เซิร์ฟเวอร์)`);
})().catch(e => { console.error('✗', e); process.exit(1); });
