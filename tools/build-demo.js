#!/usr/bin/env node
/**
 * สร้างไฟล์ docs/index.html = เว็บโหมดทดลอง (ไม่ต้องใช้ Google)
 * ใช้ Core.gs ตัวเดียวกับของจริง แต่เก็บข้อมูลใน localStorage ของเบราว์เซอร์
 *   node tools/build-demo.js
 */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const core = fs.readFileSync(path.join(root, 'apps-script/Core.gs'), 'utf8');
const html = fs.readFileSync(path.join(root, 'apps-script/Index.html'), 'utf8');

const localStore = `
/* ---- LocalStore: เก็บข้อมูลใน localStorage (โหมดทดลอง) ---- */
function sha256(ascii) {
  function rr(v, a) { return (v >>> a) | (v << (32 - a)); }
  var bytes = unescape(encodeURIComponent(ascii)), words = [], K = [], H = [], res = '', i, j;
  var primes = [], isC = {};
  for (var c = 2; primes.length < 64; c++) { if (!isC[c]) { for (i = 0; i < 313; i += c) isC[i] = c; primes.push(c); } }
  for (i = 0; i < 64; i++) { K[i] = (Math.pow(primes[i], 1 / 3) * 4294967296) | 0; if (i < 8) H[i] = (Math.pow(primes[i], 1 / 2) * 4294967296) | 0; }
  var bl = bytes.length * 8; bytes += '\\x80'; while (bytes.length % 64 - 56) bytes += '\\x00';
  for (i = 0; i < bytes.length; i++) { j = bytes.charCodeAt(i); words[i >> 2] |= j << ((3 - i) % 4) * 8; }
  words[words.length] = (bl / 4294967296) | 0; words[words.length] = bl;
  for (j = 0; j < words.length;) {
    var w = words.slice(j, j += 16), oh = H; H = H.slice(0, 8);
    for (i = 0; i < 64; i++) {
      var w15 = w[i - 15], w2 = w[i - 2], a = H[0], e = H[4];
      var t1 = H[7] + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & H[5]) ^ (~e & H[6])) + K[i] +
        (w[i] = i < 16 ? w[i] : (w[i - 16] + (rr(w15, 7) ^ rr(w15, 18) ^ (w15 >>> 3)) + w[i - 7] + (rr(w2, 17) ^ rr(w2, 19) ^ (w2 >>> 10))) | 0);
      var t2 = (rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & H[1]) ^ (a & H[2]) ^ (H[1] & H[2]));
      H = [(t1 + t2) | 0].concat(H); H[4] = (H[4] + t1) | 0; H.pop();
    }
    for (i = 0; i < 8; i++) H[i] = (H[i] + oh[i]) | 0;
  }
  for (i = 0; i < 8; i++) for (j = 3; j + 1; j--) { var b = (H[i] >> (j * 8)) & 255; res += (b < 16 ? '0' : '') + b.toString(16); }
  return res;
}
function LocalStore(prefix) {
  var mem = {};
  function key(t) { return prefix + t; }
  function load(t) {
    if (!mem[t]) { try { mem[t] = JSON.parse(localStorage.getItem(key(t)) || '[]'); } catch (e) { mem[t] = []; } }
    return mem[t];
  }
  function save(t) { try { localStorage.setItem(key(t), JSON.stringify(mem[t])); } catch (e) {} }
  this.read = function (t) { return load(t); };
  this.insert = function (t, o) { var c = {}; SCHEMA[t].forEach(function (k) { c[k] = o[k] === undefined || o[k] === null ? '' : o[k]; }); load(t).push(c); save(t); return c; };
  this.update = function (t, k, v, p) { load(t).forEach(function (r) { if (String(r[k]) === String(v)) Object.keys(p).forEach(function (x) { if (SCHEMA[t].indexOf(x) >= 0) r[x] = p[x]; }); }); save(t); };
  this.replaceAll = function (t, rows) { var self = this; mem[t] = []; rows.forEach(function (r) { self.insert(t, r); }); save(t); };
  this.remove = function (t, k, v) { mem[t] = load(t).filter(function (r) { return String(r[k]) !== String(v); }); save(t); };
  this.uuid = function () { return (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).replace(/-/g, ''); };
  this.hash = sha256;
  // ใบสั่งตัวอย่าง (ถ้ามีไฟล์วางไว้ข้างหน้าเว็บ) ใช้ลิงก์ไฟล์นั้นเป็น "เปิด PDF"
  this.saveFile = function () { return window.DEMO_PDF_URL || ''; };
  // โหมดทดลอง: เก็บ API key ใน localStorage ของเบราว์เซอร์นี้ และเรียก Gemini ตรงจากเบราว์เซอร์ (แบบ synchronous)
  this.getSecret = function (n) { try { return localStorage.getItem(prefix + 'secret_' + n) || ''; } catch (e) { return ''; } };
  this.setSecret = function (n, v) { try { if (v) localStorage.setItem(prefix + 'secret_' + n, v); else localStorage.removeItem(prefix + 'secret_' + n); } catch (e) {} };
  this.httpPost = function (url, headers, body) {
    var x = new XMLHttpRequest();
    x.open('POST', url, false);
    x.setRequestHeader('Content-Type', 'application/json');
    Object.keys(headers || {}).forEach(function (h) { x.setRequestHeader(h, headers[h]); });
    try { x.send(JSON.stringify(body)); } catch (e) { return { status: 0, text: String(e) }; }
    return { status: x.status, text: x.responseText };
  };
  this.reset = function () { Object.keys(SCHEMA).forEach(function (t) { localStorage.removeItem(key(t)); }); mem = {}; };
}
(function () {
  var st = new LocalStore('printtrack_demo_');
  window.DemoBackend = {
    api: function (method, args) {
      if (method.charAt(0) === '_') throw new Error('Unknown method');
      var core = createCore(st);
      if (typeof core[method] !== 'function') throw new Error('Unknown method: ' + method);
      return core[method].apply(null, args || []);
    },
    reset: function () { st.reset(); }
  };
})();
`;

const injected = `<script>\n/* ===== Core.gs (สร้างอัตโนมัติจาก apps-script/Core.gs) ===== */\n${core}\n${localStore}\n</script>`;
if (!html.includes('<!--DEMO_BACKEND-->')) throw new Error('marker not found');
const out = html.replace('<!--DEMO_BACKEND-->', () => injected);
fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
fs.writeFileSync(path.join(root, 'docs/index.html'), out);
console.log('built docs/index.html (' + out.length + ' bytes)');
