'use strict';
// 多账号托管骨架：每个账号独立 profile + 独立 context + 顺序执行
// 用法：
//   PLAYWRIGHT_MODULE=/path/to/playwright-core node hosted/run.js --config accounts.json
//   node hosted/run.js --config accounts.json --only alice --minutes 5
const fs = require('fs');
const path = require('path');
const { open } = require('./browser');

const SCRIPT_PATH = path.join(__dirname, '..', 'tuozhi-course-helper.user.js');

function parseArgs(argv) {
  const out = { config: 'accounts.json', only: null, minutes: 0, dry: false };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--config') out.config = argv[++i];
    else if (a === '--only') out.only = argv[++i];
    else if (a === '--minutes') out.minutes = Number(argv[++i]) || 0;
    else if (a === '--dry') out.dry = true;
  }
  return out;
}

function loadConfig(file) {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const accounts = Array.isArray(raw) ? raw : (raw.accounts || []);
  if (!accounts.length) throw new Error('配置里没有任何账号');
  return accounts;
}

function log(account, msg) {
  const t = new Date().toTimeString().slice(0, 8);
  console.log(`[${t}] [${account}] ${msg}`);
}

async function runAccount(account, { minutes, dry }) {
  const userDataDir = account.userDataDir
    || path.join(require('os').homedir(), '.tzh', 'profiles', account.name);

  log(account.name, `启动（mode=${account.mode || 'headed'}，profile=${userDataDir}）`);
  if (dry) { log(account.name, '--dry 仅打印配置，不启动浏览器'); return { ok: true, dry: true }; }

  let handle;
  try {
    handle = await open({ ...account, userDataDir });
  } catch (e) {
    log(account.name, `启动失败：${e.message}`);
    return { ok: false, error: e.message };
  }

  const { browser, context, ownsBrowser } = handle;
  const page = await context.newPage();

  // 把油猴脚本当作页面脚本注入，并补齐它依赖的 GM_* API
  const script = fs.readFileSync(SCRIPT_PATH, 'utf8');
  await context.addInitScript({
    content: `
      window.__store = window.__store || {};
      window.GM_getValue = (k, d) => (k in window.__store) ? window.__store[k] : d;
      window.GM_setValue = (k, v) => { window.__store[k] = v; try { localStorage.setItem('__tzh_' + k, JSON.stringify(v)); } catch (e) {} };
      window.GM_registerMenuCommand = () => {};
      window.GM_xmlhttpRequest = (o) => {   // 由 Node 侧代为请求（见下）
        const xhr = new XMLHttpRequest();
        xhr.open(o.method || 'GET', o.url, true);
        Object.entries(o.headers || {}).forEach(([k, v]) => xhr.setRequestHeader(k, v));
        xhr.timeout = o.timeout || 30000;
        xhr.onload = () => o.onload && o.onload({ status: xhr.status, responseText: xhr.responseText });
        xhr.onerror = () => o.onerror && o.onerror();
        xhr.ontimeout = () => o.ontimeout && o.ontimeout();
        xhr.send(o.data || null);
      };
      window.unsafeWindow = window;
    `,
  });
  await context.addInitScript({ content: script });

  page.on('pageerror', e => log(account.name, '页面异常：' + e.message));
  page.on('console', m => {
    const t = m.text();
    if (t.includes('网课助手')) log(account.name, t.replace(/^%c/, '').replace(/\s*color:[^ ]+\s*font-weight:bold\s*/, ''));
  });

  const url = account.startUrl || 'https://example.invalid/user/node';
  log(account.name, `打开 ${url}`);
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(e => {
    log(account.name, '打开失败：' + e.message);
  });

  // 激活脚本（模拟点击面板的「激活」）
  await page.evaluate(() => { try { window.__tzh && window.__tzh.setActive && window.__tzh.setActive(true); } catch (e) { } })
    .catch(() => { });

  // 空闲漂移：真人不会长时间零交互
  const { startIdleDrift } = require('../headless/human');
  const stopDrift = startIdleDrift(page, { bounds: { w: 1280, h: 800 } });

  const ms = minutes > 0 ? minutes * 60000 : 0;
  log(account.name, ms ? `托管 ${minutes} 分钟…` : '托管中（Ctrl+C 停止）');
  await new Promise(resolve => {
    if (!ms) return;                       // 无限期，靠外部信号
    const timer = setTimeout(resolve, ms);
    process.once('SIGINT', () => { clearTimeout(timer); resolve(); });
  });

  stopDrift();
  await page.close().catch(() => { });
  if (ownsBrowser && browser) await browser.close().catch(() => { });
  log(account.name, '结束');
  return { ok: true };
}

(async () => {
  const args = parseArgs(process.argv);
  const cfgPath = path.resolve(args.config);
  const accounts = loadConfig(cfgPath).filter(a => !args.only || a.name === args.only);
  if (!accounts.length) { console.error('没有匹配的账号'); process.exit(1); }

  console.log(`共 ${accounts.length} 个账号，顺序执行（并发 1，降低异常特征）`);
  const results = [];
  for (const acc of accounts) {
    results.push(await runAccount(acc, { minutes: args.minutes, dry: args.dry }));
  }
  const failed = results.filter(r => !r.ok);
  console.log(`\n完成：${results.length - failed.length} 成功 / ${failed.length} 失败`);
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
