/**
 * ตัวช่วยส่งคำขอ HTTP แบบรอผล (เรียกจาก server.js ด้วย execFileSync)
 * รับ JSON ทาง stdin: { url, method, headers, body }  ->  พิมพ์ JSON: { status, text }
 */
'use strict';
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', c => { input += c; });
process.stdin.on('end', async () => {
  try {
    const r = JSON.parse(input);
    const res = await fetch(r.url, {
      method: r.method || 'GET',
      headers: Object.assign({ 'Content-Type': 'application/json' }, r.headers || {}),
      body: r.body === undefined ? undefined : JSON.stringify(r.body),
      redirect: 'follow'
    });
    process.stdout.write(JSON.stringify({ status: res.status, text: await res.text() }));
  } catch (e) {
    process.stdout.write(JSON.stringify({ status: 0, text: String(e && e.message || e) }));
  }
});
