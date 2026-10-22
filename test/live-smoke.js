/* 真机冒烟测试：把油猴脚本注入真实站点，看能不能跑、有没有报错。
   域名通过 TZH_BASE 传入，仓库里不写死具体子域。
   注意：大模型接口是打桩的，不会发出真实请求；脚本也不会真的提交任何东西。 */
const path = require('path');
const fs = require('fs');

const { chromium, launchOptions } = require('./runtime.cjs');
const SCRIPT = require('./test-hooks.cjs').instrument(fs.readFileSync(path.join(__dirname, '..', 'tuozhi-course-helper.user.js'), 'utf8'));

const BASE = (process.env.TZH_BASE || '').replace(/\/+$/, '');
if (!BASE) {
  console.error('用法: TZH_BASE=https://<学校子域>.tuozhikj.com node live-smoke.js');
  process.exit(1);
}
let pass = 0, fail = 0;
const check = (n, ok, extra) => {
  if (ok) { pass++; console.log('  PASS  ' + n); }
  else { fail++; console.log('  FAIL  ' + n + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
};
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({
    ...launchOptions(), headless: true,
    args: ['--autoplay-policy=no-user-gesture-required', '--ignore-certificate-errors']
  });
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await ctx.newPage();

  const pageErrors = [];
  const consoleErrors = [];
  const netCalls = [];
  const scriptLogs = [];
  const httpBad = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  page.on('console', m => {
    const t = m.text();
    if (t.indexOf('网课助手') >= 0) scriptLogs.push(t.replace(/^%c/, '').replace(/\s*color:[^ ]+\s*font-weight:bold\s*/, ''));
    else if (m.type() === 'error') consoleErrors.push(t);
  });
  page.on('response', r => { if (r.status() >= 400) httpBad.push(r.status() + ' ' + r.url().replace(BASE, '').slice(0, 100)); });
  page.on('request', r => { const u = r.url(); if (u.indexOf('tuozhikj.com') >= 0) netCalls.push(r.method() + ' ' + u.replace(BASE, '')); });

  const init = `
window.__store = { tzh_cfg_v1: { ocrKey: 'smoke-test-key', ocrBase: 'https://example.invalid/v1', ocrModel: 'stub', ocrStyle: 'chat' } };
window.__ocrCalls = [];
window.GM_getValue = function(k, d){ return (k in window.__store) ? window.__store[k] : d; };
window.GM_setValue = function(k, v){ window.__store[k] = v; };
window.GM_registerMenuCommand = function(){};
window.GM_xmlhttpRequest = function(o){
  window.__ocrCalls.push(o.url);
  setTimeout(function(){ o.onload({ status: 200, responseText: JSON.stringify({ choices: [{ message: { content: 'AB12' } }] }) }); }, 30);
};
window.unsafeWindow = window;
${SCRIPT}
`;
  await page.addInitScript({ content: init });

  /* ---------- 1. 真实登录页 ---------- */
  console.log('\n== 1. 真实登录页 ' + BASE + '/user/login ==');
  const resp = await page.goto(BASE + '/user/login', { waitUntil: 'domcontentloaded', timeout: 45000 });
  check('页面可访问 (HTTP ' + resp.status() + ')', resp.status() === 200);
  await sleep(3000);

  check('脚本注入成功（面板已创建）', await page.evaluate(() => !!document.getElementById('tzh-host')));
  check('未抛任何 JS 异常', pageErrors.length === 0, pageErrors);
  check('识别为登录页', await page.evaluate(() => window.__testTzh && window.__testTzh.state().nodeId === ''));
  check('站点自带的验证码行已渲染', await page.evaluate(() => !!document.getElementById('codeImg') && !!document.getElementById('code')));

  await page.evaluate(() => window.__testTzh.setActive(true));
  await sleep(3000);
  const loginState = await page.evaluate(() => ({
    code: document.getElementById('code').value,
    ocr: window.__ocrCalls.length,
    title: document.title
  }));
  console.log('    #code =', JSON.stringify(loginState.code), '| 大模型调用 =', loginState.ocr);
  check('验证码被自动识别并填入 #code', loginState.code === 'AB12', loginState);
  check('调用了大模型接口（打桩）', loginState.ocr > 0, loginState.ocr);
  check('没有账号密码时不会盲目提交', await page.evaluate(() => location.pathname === '/user/login'));

  /* ---------- 2. 真实课程章节页（公开） ---------- */
  console.log('\n== 2. 真实章节页 /mo_course/chapter/1003265 ==');
  const before2 = pageErrors.length;
  await page.goto(BASE + '/mo_course/chapter/1003265', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await sleep(2500);
  check('章节页无脚本异常', pageErrors.length === before2, pageErrors.slice(before2));
  check('章节页也有面板', await page.evaluate(() => !!document.getElementById('tzh-host')));

  /* ---------- 3. 真实播放页（未登录会跳登录） ---------- */
  console.log('\n== 3. 真实播放页 /user/node?nodeId=900001（未登录 → 跳登录）==');
  const before3 = pageErrors.length;
  await page.goto(BASE + '/user/node?nodeId=900001', { waitUntil: 'domcontentloaded', timeout: 45000 });
  await sleep(3000);
  const finalUrl = page.url();
  console.log('    最终地址:', finalUrl.replace(BASE, ''));
  check('未登录时被重定向到登录页（符合预期）', /\/user\/login/.test(finalUrl), finalUrl);
  check('跳转过程无脚本异常', pageErrors.length === before3, pageErrors.slice(before3));
  check('跳转后脚本仍存活', await page.evaluate(() => !!window.__testTzh));

  /* ---------- 4. 安全性：没有误发请求 ---------- */
  console.log('\n== 4. 安全性检查 ==');
  const bad = netCalls.filter(c => /mouse_log|\/user\/node\/study/.test(c));
  console.log('    站内请求数:', netCalls.length);
  check('没有误发 mouse_log / node/study', bad.length === 0, bad);

  console.log('\n---- 脚本自己的日志 ----');
  console.log(scriptLogs.length ? scriptLogs.slice(-12).map(l => '   ' + l).join('\n') : '   (无)');

  console.log('\n---- 页面 JS 异常 ----');
  console.log(pageErrors.length ? pageErrors : '无');

  console.log('\n---- HTTP 4xx/5xx ----');
  console.log(httpBad.length ? httpBad : '无');

  console.log('\n---- console.error ----');
  console.log(consoleErrors.length ? consoleErrors.slice(0, 6) : '无');

  console.log(`\n================  ${pass} passed, ${fail} failed  ================\n`);
  await browser.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('SMOKE CRASH', e); process.exit(2); });
