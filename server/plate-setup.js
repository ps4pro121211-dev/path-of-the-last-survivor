/**
 * ย้ายระบบเพลท (PlateServer แบบ PowerShell) มารันในเซิร์ฟเวอร์นี้ — install-windows.bat เรียกให้เอง เมื่อมีโฟลเดอร์ ..\plate
 *   1. หา PlateServer ตัวเดิม (โปรแกรมที่เปิดพอร์ต 8080 อยู่ / ทางลัดใน Startup / C:\PlateServer)
 *   2. คัดลอกข้อมูล data\*.json ของตัวเดิมมาไว้ที่ server\data\plate\data (เฉพาะครั้งแรก — ถ้ามีข้อมูลแล้วจะไม่ทับ)
 *   3. ปิด PlateServer ตัวเดิม และเอาทางลัดเปิดอัตโนมัติออก (เซิร์ฟเวอร์นี้เปิดพอร์ต 8080 ให้แทน ลิงก์เดิมใช้ได้ต่อ)
 * ไม่ลบไฟล์ใดๆ ของ PlateServer ตัวเดิม (โฟลเดอร์ C:\PlateServer ยังอยู่ครบ ใช้กู้คืนได้)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DATA = path.join(__dirname, 'data');
const DEST = path.join(DATA, 'plate', 'data');
function readConfig() { try { return JSON.parse(fs.readFileSync(path.join(DATA, 'config.json'), 'utf8')); } catch (e) { return {}; } }
const PLATE_PORT = Number(readConfig().platePort ?? 8080) || 8080;
function ps(cmd) {
  try { return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim(); } catch (e) { return ''; }
}

if (!fs.existsSync(path.join(__dirname, '..', 'plate', 'index.html'))) { console.log('  (ไม่มีโฟลเดอร์ plate — ข้ามระบบเพลท)'); process.exit(0); }
if (process.platform !== 'win32') { console.log('  (ไม่ใช่ Windows — ข้ามการย้าย PlateServer)'); process.exit(0); }

// 1) หาโฟลเดอร์และโปรแกรมของ PlateServer ตัวเดิม
const dirs = [];
const run = ps(`$c = Get-NetTCPConnection -LocalPort ${PLATE_PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1; if ($c) { $p = Get-CimInstance Win32_Process -Filter ("ProcessId=" + $c.OwningProcess); $p.ProcessId.ToString() + '|' + $p.Name + '|' + $p.CommandLine }`);
let oldPid = 0;
if (run) {
  const [pid, name, cmd] = run.split('|');
  const m = /-File\s+"?([^"]*server\.ps1)/i.exec(cmd || '');
  if (/powershell/i.test(name) && m) { oldPid = Number(pid); dirs.push(path.dirname(m[1])); }
  else if (!/node/i.test(name)) console.log('  [!] พอร์ต ' + PLATE_PORT + ' มีโปรแกรมอื่นใช้อยู่ (' + name + ') — ระบบเพลทจะเปิดได้เฉพาะที่ /plate/');
}
const startups = ps("[Environment]::GetFolderPath('Startup'); [Environment]::GetFolderPath('CommonStartup')").split(/\r?\n/).filter(Boolean);
const links = [];
startups.forEach(d => ['Plate System Server.lnk', 'PlateSystemServer.bat'].forEach(n => { const f = path.join(d, n); if (fs.existsSync(f)) links.push(f); }));
links.filter(f => /\.lnk$/i.test(f)).forEach(f => {
  const t = ps(`(New-Object -ComObject WScript.Shell).CreateShortcut('${f.replace(/'/g, "''")}').TargetPath`);
  if (t) dirs.push(path.dirname(t));
});
dirs.push('C:\\PlateServer');
const src = dirs.map(d => path.join(d, 'data')).find(d => fs.existsSync(d) && fs.readdirSync(d).some(n => /\.json$/i.test(n)));

// 2) คัดลอกข้อมูล (ครั้งแรกเท่านั้น)
fs.mkdirSync(DEST, { recursive: true });
const have = fs.readdirSync(DEST).filter(n => /\.json$/i.test(n));
if (src && !have.length) {
  const files = fs.readdirSync(src).filter(n => /\.json$/i.test(n));
  files.forEach(n => fs.copyFileSync(path.join(src, n), path.join(DEST, n)));
  console.log('  ✔ คัดลอกข้อมูลระบบเพลท ' + files.length + ' ไฟล์ จาก ' + src);
  const cfg = path.join(path.dirname(src), 'config.json');
  try {
    const t = JSON.parse(fs.readFileSync(cfg, 'utf8')).token;
    if (t) { const c = readConfig(); if (!c.plateToken) { c.plateToken = String(t); fs.writeFileSync(path.join(DATA, 'config.json'), JSON.stringify(c, null, 2)); console.log('  ✔ ใช้ Token เดิมของระบบเพลท'); } }
  } catch (e) { /* ไม่มี config.json เดิม */ }
} else if (have.length) console.log('  ✔ มีข้อมูลระบบเพลทอยู่แล้ว ' + have.length + ' ไฟล์ (ไม่คัดลอกทับ)');
else console.log('  - ไม่พบข้อมูล PlateServer ตัวเดิม (เริ่มใหม่ หรือคัดลอก data\\*.json ไปไว้ที่ ' + DEST + ' เอง)');

// 3) ปิดตัวเดิม + เอาทางลัดเปิดอัตโนมัติออก
if (oldPid) { ps('Stop-Process -Id ' + oldPid + ' -Force'); console.log('  ✔ ปิด PlateServer ตัวเดิม (PowerShell) แล้ว'); }
links.forEach(f => { try { fs.unlinkSync(f); console.log('  ✔ เอาการเปิดอัตโนมัติของ PlateServer ตัวเดิมออก: ' + path.basename(f)); } catch (e) { console.log('  [!] ลบทางลัดไม่ได้: ' + f); } });
