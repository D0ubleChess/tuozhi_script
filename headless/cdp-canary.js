// 对比：完全无 CDP 的真实浏览器 vs Playwright 托管 vs CDP attach
// 页面自己把探测结果 POST 回来，避免用 CDP 去读（那会污染结果）
const path = require('path'), fs = require('fs'), http = require('http'), os = require('os');
const { spawn } = require('child_process');
const { chromium, launchOptions } = require('../test/runtime.cjs');
const CFI = launchOptions().executablePath;
const { findChrome } = require('../hosted/browser');
const CHROME = findChrome();
const sleep = ms => new Promise(r => setTimeout(r, ms));

const PROBE = `<!DOCTYPE html><html><body><script>
(async () => {
  const out = {};
  out.webdriver = navigator.webdriver;
  out.ua = navigator.userAgent;
  out.plugins = navigator.plugins.length;
  out.chrome = typeof window.chrome;
  try {
    const gl = document.createElement('canvas').getContext('webgl');
    const d = gl && gl.getExtension('WEBGL_debug_renderer_info');
    out.gl = d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'n/a';
  } catch (e) { out.gl = 'err'; }

  // CDP canary：Runtime.enable 会劫持 console 序列化，从而读取 .stack
  let hits = 0;
  const err = new Error('canary');
  Object.defineProperty(err, 'stack', { configurable: true, get() { hits++; return ''; } });
  try { console.debug('canary', err); } catch (e) {}
  await new Promise(r => setTimeout(r, 60));
  out.cdpCanary = hits;   // >0 说明有 CDP 在监听

  // 自动化标志位
  out.winKeys = ['cdc_adoQpoasnfa76pfcZLmcfl_Array','__playwright','__puppeteer_evaluation_script__','__nightmare']
    .filter(k => k in window);
  await fetch('/report', { method: 'POST', body: JSON.stringify(out) });
})();
</script></body></html>`;

function startServer() {
  return new Promise(resolve => {
    let got = null;
    const srv = http.createServer((req, res) => {
      if (req.method === 'POST' && req.url === '/report') {
        let b = '';
        req.on('data', c => b += c);
        req.on('end', () => { got = JSON.parse(b); res.writeHead(204); res.end(); });
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(PROBE);
    });
    srv.listen(0, '127.0.0.1', () => {
      resolve({ srv, port: srv.address().port, report: () => got, wait: async (ms = 8000) => {
        const t0 = Date.now();
        while (!got && Date.now() - t0 < ms) await sleep(100);
        return got;
      } });
    });
  });
}

async function runBare(port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tzh-bare-'));
  const proc = spawn(CHROME, [
    '--headless=new', '--user-data-dir=' + dir, '--no-first-run',
    '--no-default-browser-check', '--disable-gpu-sandbox', '--no-sandbox',
    `http://127.0.0.1:${port}/`,
  ], { stdio: 'ignore' });
  return proc;
}

async function runCdpAttach(port) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tzh-cdp-'));
  const proc = spawn(CHROME, [
    '--headless=new', '--user-data-dir=' + dir, '--no-first-run',
    '--no-default-browser-check', '--no-sandbox',
    '--remote-debugging-port=9333', 'about:blank',
  ], { stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch('http://127.0.0.1:9333/json/version'); if (r.ok) break; } catch (_) { }
    await sleep(150);
  }
  const b = await chromium.connectOverCDP('http://127.0.0.1:9333');
  const ctx = b.contexts()[0] || await b.newContext();
  const p = await ctx.newPage();
  await p.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
  return { proc, b };
}

(async () => {
  const results = {};

  // 1) 完全裸跑（无任何自动化）
  const s1 = await startServer();
  const p1 = await runBare(s1.port);
  results.bare = await s1.wait();
  try { p1.kill('SIGKILL'); } catch (_) { }
  s1.srv.close();

  // 2) Playwright 直接启动（Chromium for Testing）
  const s2 = await startServer();
  const b2 = await chromium.launch({ executablePath: CFI, headless: true, args: ['--no-sandbox'] });
  const pg2 = await b2.newPage();
  await pg2.goto(`http://127.0.0.1:${s2.port}/`, { waitUntil: 'load' });
  results.playwright = await s2.wait();
  await b2.close(); s2.srv.close();

  // 3) 真实 Chrome + Playwright channel（仍带自动化）
  const s3 = await startServer();
  let b3;
  try {
    b3 = await chromium.launch({ channel: 'chrome', headless: true, args: ['--no-sandbox'] });
    const pg3 = await b3.newPage();
    await pg3.goto(`http://127.0.0.1:${s3.port}/`, { waitUntil: 'load' });
    results.chromeChannel = await s3.wait();
  } catch (e) { results.chromeChannel = { err: e.message.slice(0, 60) }; }
  if (b3) await b3.close(); s3.srv.close();

  // 4) 手动启动真实 Chrome + CDP attach（无自动化参数）
  const s4 = await startServer();
  const { proc: p4, b: b4 } = await runCdpAttach(s4.port);
  results.cdpAttach = await s4.wait();
  try { await b4.close(); } catch (_) { }
  try { p4.kill('SIGKILL'); } catch (_) { }
  s4.srv.close();

  console.log('\n═══ 非 JS 手段对照 ═══\n');
  const cols = ['bare', 'playwright', 'chromeChannel', 'cdpAttach'];
  const name = { bare: '裸跑(无CDP)', playwright: 'PW+CFI', chromeChannel: 'PW+Chrome', cdpAttach: 'CDP attach' };
  const rows = ['webdriver', 'cdpCanary', 'plugins', 'chrome', 'winKeys'];
  console.log('  ' + ''.padEnd(14) + cols.map(c => name[c].padEnd(15)).join(''));
  for (const r of rows) {
    const vals = cols.map(c => {
      const v = (results[c] || {})[r];
      return (Array.isArray(v) ? (v.length ? v.join('|') : '∅') : String(v)).slice(0, 14).padEnd(15);
    });
    console.log('  ' + r.padEnd(14) + vals.join(''));
  }
  console.log('\n  UA:');
  for (const c of cols) {
    const ua = ((results[c] || {}).ua || '-');
    console.log(`    ${name[c].padEnd(15)} ${ua.includes('HeadlessChrome') ? '❌ 含 HeadlessChrome' : '✓ 无 Headless 标记'}  ${ua.slice(0, 78)}`);
  }
  console.log('\n  WebGL renderer:');
  for (const c of cols) console.log(`    ${name[c].padEnd(15)} ${(results[c] || {}).gl || '-'}`);
})().catch(e => { console.error('CRASH', e); process.exit(1); });
