// 指纹对照 + 鼠标 isTrusted 对照
const path = require('path'), fs = require('fs'), http = require('http');
const { chromium, launchOptions } = require('../test/runtime.cjs');
const CHROME = launchOptions().executablePath;
const STEALTH = fs.readFileSync(path.join(__dirname, 'stealth.js'), 'utf8');
const { humanMove, humanClick, sleep } = require('./human');

const PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>fp</title></head><body>
<div id="box" style="width:300px;height:200px;background:#222;margin:40px"></div>
<div id="log"></div>
<script>
window.__evts = [];
document.addEventListener('mousemove', e => window.__evts.push({ trusted: e.isTrusted, x: Math.round(e.clientX), y: Math.round(e.clientY) }));
</script></body></html>`;

function serve() {
  return new Promise(res => {
    const s = http.createServer((q, r) => {
      r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); r.end(PAGE);
    });
    s.listen(0, '127.0.0.1', () => res(s));
  });
}

async function collect(page) {
  return await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl');
    const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
    const out = {
      webdriver: navigator.webdriver,
      languages: (navigator.languages || []).join(','),
      plugins: navigator.plugins ? navigator.plugins.length : -1,
      hardwareConcurrency: navigator.hardwareConcurrency,
      deviceMemory: navigator.deviceMemory,
      chromeObj: typeof window.chrome,
      webglVendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
      webglRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
      platform: navigator.platform,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      screen: screen.width + 'x' + screen.height,
      ua: navigator.userAgent.slice(0, 42) + '…',
    };
    try {
      out.toStringLeak = Object.getOwnPropertyDescriptor(Navigator.prototype, 'webdriver')
        ? String(Object.getOwnPropertyDescriptor(Navigator.prototype, 'webdriver').get).slice(0, 46)
        : '(native)';
      out.toStringLeak = out.toStringLeak.slice(0, 46);
    } catch (e) { out.toStringLeak = 'ERR'; }
    return out;
  });
}

(async () => {
  const srv = await serve();
  const base = 'http://127.0.0.1:' + srv.address().port;

  const launch = async (mode) => {
    const useArgs = mode !== 'plain';
    const useStealth = mode === 'both';
    const args = ['--no-sandbox'].concat(useArgs ? ['--disable-blink-features=AutomationControlled'] : []);
    const b = await chromium.launch({
      executablePath: CHROME, headless: true,
      ignoreDefaultArgs: useArgs ? ['--enable-automation'] : [], args,
    });
    const ctx = await b.newContext({
      viewport: { width: 1280, height: 720 }, screen: { width: 1512, height: 982 },
      deviceScaleFactor: 2, locale: 'zh-CN', timezoneId: 'Asia/Shanghai',
    });
    if (useStealth) await ctx.addInitScript({ content: STEALTH });
    const p = await ctx.newPage();
    await p.goto(base, { waitUntil: 'load' });
    await sleep(300);
    return { b, p };
  };

  const plain = await launch('plain');
  const argsOnly = await launch('args');
  const both = await launch('both');
  const a = await collect(plain.p), b2 = await collect(argsOnly.p), c = await collect(both.p);

  console.log('\n═══ 三种启动方式对照 ═══');
  console.log('  plain  = 默认（什么也不加）');
  console.log('  args   = 仅加 --disable-blink-features=AutomationControlled + 去 --enable-automation');
  console.log('  both   = args + stealth.js\n');
  const keys = Object.keys(a);
  console.log('  ' + '项'.padEnd(20) + 'plain'.padEnd(30) + 'args'.padEnd(30) + 'both');
  for (const k of keys) {
    const f = v => String(v).slice(0, 28).padEnd(30);
    const va = String(a[k]), vc = String(c[k]);
    const flag = va === vc ? ' ' : '≠';
    console.log(`${flag} ${k.padEnd(20)}${f(a[k])}${f(b2[k])}${f(c[k])}`);
  }

  // ---- 鼠标 isTrusted 对照 ----
  console.log('\n═══ 鼠标事件 isTrusted ═══');
  await plain.p.evaluate(() => { window.__evts = []; });
  await plain.p.evaluate(() => {
    const b = document.getElementById('box');
    const r = b.getBoundingClientRect();
    for (let i = 0; i < 6; i++) {
      b.dispatchEvent(new MouseEvent('mousemove', {
        bubbles: true, clientX: r.left + 20 + i * 12, clientY: r.top + 20 + i * 6,
      }));
    }
  });
  await sleep(120);
  const e1 = await plain.p.evaluate(() => window.__evts.slice(0, 4));

  await plain.p.evaluate(() => { window.__evts = []; });
  const box = await plain.p.locator('#box').boundingBox();
  await humanMove(plain.p, box.x + 150, box.y + 100, { bounds: { w: 1280, h: 720 } });
  await humanClick(plain.p, box.x + 150, box.y + 100, { bounds: { w: 1280, h: 720 } });
  await sleep(200);
  const e2 = await plain.p.evaluate(() => ({
    total: window.__evts.length,
    trusted: window.__evts.filter(e => e.trusted).length,
    sample: window.__evts.slice(0, 3),
  }));

  console.log(`  JS dispatchEvent  : isTrusted = ${e1.map(e => e.trusted).join(',')}   ← 一眼假`);
  console.log(`  CDP page.mouse    : ${e2.trusted}/${e2.total} 个事件 isTrusted=true`);
  console.log(`  轨迹采样          : ${JSON.stringify(e2.sample.map(e => [e.x, e.y]))}`);

  await plain.b.close(); await argsOnly.b.close(); await both.b.close(); srv.close();
})().catch(e => { console.error('CRASH', e); process.exit(1); });
