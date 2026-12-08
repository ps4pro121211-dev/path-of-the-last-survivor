/**
 * แก้ปัญหา "เครื่องเซิร์ฟเวอร์เปิดได้ (localhost) แต่เครื่องอื่น/มือถือเปิดไม่ได้"
 * เรียกผ่าน fix-network.bat (Run as administrator) — หรือ install-windows.bat เรียก `node netfix.js firewall`
 *
 *  1. ตรวจว่าเซิร์ฟเวอร์ทำงานอยู่
 *  2. ลบกฎไฟร์วอลล์ที่ "บล็อก" node.exe (Windows สร้างให้เองเมื่อเคยกด Cancel / ไม่อนุญาต ตอนเปิด node ครั้งแรก
 *     — กฎบล็อกชนะกฎอนุญาตเสมอ ทำให้เครื่องอื่นเข้าไม่ได้แม้เปิดพอร์ตแล้ว)
 *  3. เปิดพอร์ตของระบบนี้ให้ทุกประเภทเครือข่าย (Private / Public / Domain) — Wi-Fi โรงงานที่ Windows ตั้งเป็น Public ก็เข้าได้
 *  4. แสดงที่อยู่ IP ทุกการ์ดเครือข่าย พร้อมทดสอบว่าเปิดได้หรือไม่ และแจ้งเตือนเรื่อง proxy
 */
'use strict';
const fs = require('fs');
const os = require('os');
const net = require('net');
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');

const CONFIG_FILE = path.join(__dirname, 'data', 'config.json');
function readConfig() { try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch (e) { return {}; } }
const PORT = Number(process.env.PORT) || Number(readConfig().port) || 8080;
// ระบบเพลทรันในเซิร์ฟเวอร์เดียวกัน → เปิดพอร์ตเดิมของ PlateServer ในไฟร์วอลล์ด้วย
const PLATE_PORT = fs.existsSync(path.join(__dirname, '..', 'plate', 'index.html')) ? Number(readConfig().platePort ?? 8080) || 0 : 0;
const PORTS = PLATE_PORT && PLATE_PORT !== PORT ? PORT + ',' + PLATE_PORT : String(PORT);
const onlyFirewall = process.argv[2] === 'firewall';
const isWin = process.platform === 'win32';

function ps(cmd) {
  return execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
}
function sh(file, args) {
  return execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
}
function health(host) {
  return new Promise(res => {
    const req = http.get({ host, port: PORT, path: '/health', timeout: 3000 }, r => {
      let b = ''; r.on('data', c => { b += c; }); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { res(null); } });
    });
    req.on('error', () => res(null)); req.on('timeout', () => { req.destroy(); res(null); });
  });
}
function tcp(host) {
  return new Promise(res => {
    const s = net.connect({ host, port: PORT, timeout: 3000 }, () => { s.destroy(); res(true); });
    s.on('error', () => res(false)); s.on('timeout', () => { s.destroy(); res(false); });
  });
}
const VIRTUAL = /vethernet|virtualbox|vmware|hyper-v|wsl|docker|loopback|bluetooth|npcap|tap-|tun|vpn|zerotier|tailscale|radmin|hamachi/i;

function firewall() {
  if (!isWin) { console.log('  (ข้ามขั้นไฟร์วอลล์ — ไม่ใช่ Windows)'); return; }
  // 2) ลบกฎบล็อก node.exe ขาเข้า
  try {
    const n = ps("$r = @(Get-NetFirewallApplicationFilter | Where-Object { $_.Program -like '*node.exe' } | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and $_.Action -eq 'Block' }); $r | Remove-NetFirewallRule; $r.Count");
    console.log(Number(n) > 0 ? '  ✔ ลบกฎไฟร์วอลล์ที่บล็อก Node.js แล้ว ' + n + ' กฎ (สาเหตุหลักที่เครื่องอื่นเข้าไม่ได้)' : '  ✔ ไม่พบกฎที่บล็อก Node.js');
  } catch (e) { console.log('  [!] ตรวจกฎบล็อก Node.js ไม่สำเร็จ: ' + String(e.message).split('\n')[0]); }
  // 3) เปิดพอร์ตทุกประเภทเครือข่าย
  try {
    try { sh('netsh', ['advfirewall', 'firewall', 'delete', 'rule', 'name=PrintTracker']); } catch (e) { }
    sh('netsh', ['advfirewall', 'firewall', 'add', 'rule', 'name=PrintTracker', 'dir=in', 'action=allow', 'protocol=TCP', 'localport=' + PORTS, 'profile=any']);
    console.log('  ✔ เปิดพอร์ต ' + PORTS + ' ในไฟร์วอลล์ (ทุกประเภทเครือข่าย Private/Public/Domain)');
  } catch (e) { console.log('  [!] เปิดพอร์ตในไฟร์วอลล์ไม่สำเร็จ — ต้องคลิกขวาแล้วเลือก Run as administrator'); }
}

(async () => {
  if (onlyFirewall) return firewall();

  console.log('\n=== ตรวจและแก้การเข้าใช้จากเครื่องอื่น (พอร์ต ' + PORT + ') ===\n');
  // 1) เซิร์ฟเวอร์ทำงานอยู่ไหม
  const h = await health('127.0.0.1');
  if (h && h.version) console.log('  ✔ เซิร์ฟเวอร์ทำงานอยู่ (เวอร์ชัน ' + h.version + ')');
  else if (await tcp('127.0.0.1')) {
    console.log('  [!] พอร์ต ' + PORT + ' มีโปรแกรมอื่นใช้อยู่ (ไม่ใช่ระบบติดตามงานพิมพ์ เช่น DummyServer ใช้ 8090, PlateServer ใช้ 8080)');
    console.log('      → คลิกขวา install-windows.bat → Run as administrator ระบบจะย้ายไปพอร์ตว่างให้ (เริ่มที่ 8100)');
  } else {
    console.log('  [!] เซิร์ฟเวอร์ไม่ได้ทำงานที่พอร์ต ' + PORT + ' — คลิกขวา restart-server.bat → Run as administrator แล้วรันไฟล์นี้อีกครั้ง');
  }

  firewall();

  // ประเภทเครือข่าย (ข้อมูลประกอบ)
  if (isWin) {
    try {
      const prof = ps("Get-NetConnectionProfile | ForEach-Object { $_.InterfaceAlias + ' = ' + $_.NetworkCategory }");
      if (prof) console.log('  ℹ ประเภทเครือข่าย: ' + prof.split(/\r?\n/).join(' · ') + ' (เปิดพอร์ตให้ทุกประเภทแล้ว)');
    } catch (e) { }
  }

  // 4) ที่อยู่ IP + ทดสอบ
  console.log('\n  ที่อยู่สำหรับเปิดจากมือถือ/คอมเครื่องอื่น (ต้องต่อ Wi-Fi/LAN เดียวกับเครื่องนี้):');
  const ifs = os.networkInterfaces();
  let good = 0;
  for (const name of Object.keys(ifs)) {
    for (const a of ifs[name] || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || /^169\.254\./.test(a.address)) continue;
      const ok = await tcp(a.address);
      const virt = VIRTUAL.test(name);
      const mark = virt ? '  (การ์ดจำลอง/VPN — ไม่ใช่ตัวนี้)' : ok ? '  ← ใช้ที่อยู่นี้' : '  [!] เปิดไม่ได้';
      if (ok && !virt) good++;
      console.log('    http://' + a.address + ':' + PORT + '   [' + name + ']' + mark);
    }
  }
  if (!good) console.log('    [!] ไม่พบการ์ดเครือข่ายที่ใช้งานได้ — ตรวจว่าเครื่องนี้ต่อ Wi-Fi/LAN ของโรงงานอยู่');

  // proxy ของ Windows (ทำให้เบราว์เซอร์ส่งที่อยู่ IP ไปที่ proxy แทน)
  if (isWin) {
    try {
      const p = ps("$s = Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'; if ($s.ProxyEnable -eq 1) { [string]$s.ProxyServer }");
      if (p) console.log('\n  [!] เครื่องนี้ตั้ง proxy ไว้ (' + p + ') — ถ้าเครื่องอื่นก็ตั้ง proxy ให้ใส่ที่อยู่ IP ข้างบนใน "Don\'t use the proxy server for" ของเครื่องนั้น');
    } catch (e) { }
  }

  console.log('\n  ถ้ายังเปิดจากเครื่องอื่นไม่ได้:');
  console.log('   - ต้องพิมพ์ :' + PORT + ' ต่อท้ายเลข IP เสมอ และขึ้นต้นด้วย http:// (ไม่ใช่ https://)');
  console.log('   - มือถือต้องต่อ Wi-Fi โรงงาน (ไม่ใช่ 4G/5G) และไม่ใช่ Wi-Fi แขก (Guest) — Wi-Fi แขกมักกันไม่ให้เครื่องคุยกัน');
  console.log('   - ถ้ามีโปรแกรมแอนตี้ไวรัส (ESET, Kaspersky, Avast ฯลฯ) ให้อนุญาต node.exe หรือพอร์ต ' + PORT + ' ในไฟร์วอลล์ของโปรแกรมนั้น');
  console.log('');
})();
