/**
 * ตัวช่วยเลือกพอร์ตสำหรับไฟล์ .bat
 *   node port.js get        -> พอร์ตที่ตั้งไว้ (ค่าเริ่มต้น 8080)
 *   node port.js set 8100   -> บันทึกพอร์ตลง data/config.json
 *   node port.js check      -> exit 0 = ว่าง หรือเป็นระบบนี้เอง, exit 2 = มีโปรแกรมอื่นใช้อยู่ / เป็นพอร์ตที่สงวนไว้
 *   node port.js suggest    -> พอร์ตว่างถัดไป (เริ่ม 8100)
 *   node port.js plate      -> พอร์ตของระบบเพลท (platePort ค่าเริ่มต้น 8080)
 *
 * พอร์ตสงวน: โปรแกรมอื่นในโรงงานใช้อยู่ แม้ตอนติดตั้งจะยังไม่ได้เปิด (DummyServer 8090) และพอร์ตของระบบเพลท (8080) เมื่อมีโฟลเดอร์ plate
 * ถ้าตั้ง port ใน data/config.json เอง ให้ใส่ "portLocked": true เพื่อไม่ให้ระบบย้ายพอร์ตให้
 */
'use strict';
const fs = require('fs');
const net = require('net');
const http = require('http');
const path = require('path');
const FILE = path.join(__dirname, 'data', 'config.json');
function read() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { return {}; } }
function port() { return Number(read().port) || 8080; }
// มีระบบเพลท (โฟลเดอร์ plate) → พอร์ตเดิมของ PlateServer สงวนให้ระบบเพลท (ค่า platePort ใน config, ค่าเริ่มต้น 8080)
const PLATE = fs.existsSync(path.join(__dirname, '..', 'plate', 'index.html'));
const RESERVED = [8090].concat(PLATE && Number(read().platePort ?? 8080) ? [Number(read().platePort ?? 8080)] : []);
function free(p) {
  return new Promise(res => {
    const s = net.createServer().once('error', () => res(false)).once('listening', () => s.close(() => res(true)));
    s.listen(p, '0.0.0.0');
  });
}
function isOurs(p) {
  return new Promise(res => {
    const req = http.get({ host: '127.0.0.1', port: p, path: '/health', timeout: 3000 }, r => {
      let b = ''; r.on('data', c => { b += c; }); r.on('end', () => res(/"version":"\d{4}\.\d\d\.\d\d/.test(b)));
    });
    req.on('error', () => res(false)); req.on('timeout', () => { req.destroy(); res(false); });
  });
}
(async () => {
  const cmd = process.argv[2];
  if (cmd === 'get') return console.log(port());
  if (cmd === 'plate') return console.log(Number(read().platePort ?? 8080));
  if (cmd === 'set') {
    const p = Number(process.argv[3]);
    if (!(p > 0 && p < 65536)) { console.error('พอร์ตไม่ถูกต้อง'); process.exit(1); }
    const c = read(); c.port = p;
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(c, null, 2));
    return console.log(p);
  }
  if (cmd === 'check') {
    const p = port();
    if (RESERVED.includes(p) && !read().portLocked) process.exit(2);
    process.exit((await free(p)) || (await isOurs(p)) ? 0 : 2);
  }
  if (cmd === 'suggest') { for (let p = 8100; p < 8200; p++) if (await free(p)) return console.log(p); return console.log(8100); }
  console.error('usage: node port.js get|set N|check|suggest'); process.exit(1);
})();
