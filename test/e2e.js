/* End-to-end test for the tuozhi userscript against a mock of the site's play page. */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { chromium, launchOptions } = require('./runtime.cjs');
const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'tuozhi-course-helper.user.js'), 'utf8');
const SCRIPT = require('./test-hooks.cjs').instrument(SOURCE);
const CAPTCHA = path.join(__dirname, 'captcha-sample.png');

/* ---------------- mock site ---------------- */
const MOCK = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>mock play page</title></head><body>
<input type="hidden" id="video-file" value="/test.mp4">
<input type="hidden" id="video-nodeId" value="900001">
<input type="hidden" id="school-id" value="38">
<input type="hidden" id="user-id" value="1000001">
<input type="hidden" id="courseId" value="800001">
<input type="hidden" id="study-state" value="__STATE__">
<input type="hidden" id="video-duration" value="600">
<div id="videoContent" style="width:320px;height:240px;background:#000">
  <video id="v1" src="/test.mp4" loop muted playsinline style="width:100%"></video>
</div>
<div id="video-captcha"></div>
<div id="menu">__MENU__</div>
<script>
window.__posts = [];
window.__tw = null;
window.__captchaSubmitCount = 0;
var v = document.getElementById('v1');
// 模拟“被浏览器节流”的站点计时器：每 3 秒才 +1，但每 3 秒都提交一次
var totalTime = 0, playState = 'stop', studyTime = 0;
v.addEventListener('play', function(){ playState = 'playing'; });
v.addEventListener('pause', function(){ playState = 'pause'; });
v.addEventListener('ended', function(){ playState = 'ended'; });
setInterval(function(){ if (playState === 'playing') totalTime++; }, 3000);
setInterval(function(){
  if (totalTime <= studyTime) return;
  studyTime = totalTime;
  var xhr = new XMLHttpRequest();
  xhr.open('POST', '/user/node/study');
  xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
  xhr.send('nodeId=900001&studyId=0&studyTime=' + totalTime + '&raw=' + totalTime);
}, 3000);

// 模拟服务端 need_code=1：复刻 /static/user/js/video.js 里那段弹窗 DOM
window.showCaptcha = function(){
  var temp = document.createElement('div');
  temp.id = 'capbox';
  temp.innerHTML = '<div style="height:40px">为了确认是您本人在操作，需要输入验证码。</div>' +
    '<div style="height:50px">' +
    '<input id="yzCode" type="text" style="display:none;height:40px;width:90px">' +
    '<input type="text" placeholder="请输入验证码" style="height:40px;width:90px">' +
    '<img id="codeImg" style="opacity:0;height:40px" src="/service/code?r=1">' +
    '<img id="codeImgVis" style="margin-left:-85px;height:40px" src="/service/code?r=2">' +
    '</div>' +
    '<div class="layui-layer-btn"><a class="layui-layer-btn0" href="javascript:;">开始播放</a>' +
    '<a class="layui-layer-btn1" href="javascript:;">取消</a></div>';
  document.body.appendChild(temp);
  var vis = temp.querySelector('input[placeholder="请输入验证码"]');
  vis.addEventListener('mousedown', function(){ window.__tw = '_'; });
  temp.querySelector('.layui-layer-btn0').addEventListener('click', function(){
    window.__captchaSubmit = (vis.value || '') + (window.__tw || '');
    window.__captchaSubmitCount++;   // 两次识别的结果字符串相同，用计数才能区分
    temp.remove();
  });
};
// 复刻 /static/captcha/captcha.min.js 的 DOM 与点击语义（点击绑在 .xcaptcha_imgbox，取 offsetX/offsetY）
window.__xcClicks = []; window.__xcDone = false;
window.showXcaptcha = function(){
  var w = document.createElement('div');
  w.className = 'xcaptcha xon';
  w.innerHTML = '<div class="xcaptcha_in"><div class="xcaptcha_box">' +
    '<div class="xcaptcha_imgbox" style="position:relative;width:270px;height:120px">' +
      '<img class="xcaptcha_img" style="width:270px;height:120px" src="/service/code?code=test">' +
      '<div class="xcaptcha_cover"></div></div>' +
    '<div class="xcaptcha_p"><p>请依次点击图中的: <span class="xcaptcha_span">' +
      '<i class="icaptcha-apple"></i><i class="icaptcha-car"></i><i class="icaptcha-dog"></i>' +
    '</span> <span class="xcaptcha_rebtn"><i class="icaptcha-refresh"></i></span></p></div>' +
    '</div></div>';
  document.body.appendChild(w);
  var box = w.querySelector('.xcaptcha_imgbox'), n = 0;
  box.addEventListener('click', function(e){
    window.__xcClicks.push({ x: e.offsetX, y: e.offsetY });
    if (++n >= 3) window.__xcDone = true;
  });
};
// 模拟“第三方已下线”：图片永远加载不出来
window.showXcaptchaDead = function(){
  var w = document.createElement('div');
  w.className = 'xcaptcha xon';
  w.innerHTML = '<div class="xcaptcha_in"><div class="xcaptcha_box">' +
    '<div class="xcaptcha_imgbox" style="position:relative;width:270px;height:120px">' +
      '<img class="xcaptcha_img" style="width:270px;height:120px" src="/service/nope.png">' +
    '</div>' +
    '<div class="xcaptcha_p"><p>请依次点击图中的: <span class="xcaptcha_span">' +
      '<i class="icaptcha-apple"></i></span></p></div>' +
    '</div></div>';
  document.body.appendChild(w);
};
</script></body></html>`;

const CHAPTER = `<html><body><div class="ndetail-menu">
<div class="group"><div class="list">
<a href="/user/node?nodeId=900004">[1.1]</a>
<a href="/user/node?nodeId=900005">[1.2]</a>
<a href="/user/node?nodeId=900001">[1.3]</a>
<a href="/user/node?nodeId=900002">[1.4]</a>
<a href="/user/node?nodeId=900003">[1.5]</a>
</div></div></div></body></html>`;

const LOGIN = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>login</title></head><body>
<form id="loginForm" method="post">
  <input id="username" type="text" name="username">
  <input id="password" type="password" name="password">
  <input id="code" type="text" name="code" placeholder="请输入验证码">
  <img id="codeImg" src="/service/code?r=login">
  <input type="submit" value="登录">
</form>
<script>
window.__submitted = null;
document.getElementById('loginForm').addEventListener('submit', function(e){
  e.preventDefault(); window.__submitted = document.getElementById('code').value;
});
</script></body></html>`;

const RECORD = `<html><body><table>
<tr><td>视频章节名称</td><td>开始时间</td><td>完成时间</td><td>观看次数</td><td>观看时长</td><td>视频时长</td><td>状态</td></tr>
<tr><td>1.1国家安全概念与内涵</td><td>10-18 20:00:18</td><td>10-18 22:41:21</td><td>4</td><td>00:19:21</td><td>00:20:24</td><td>已学</td></tr>
<tr><td>1.2 国家安全的重要性</td><td></td><td></td><td>0</td><td>00:03:00</td><td>00:03:28</td><td>未学完</td></tr>
<tr><td>1.3当代大学生学习国家安全</td><td></td><td></td><td>0</td><td>00:00:00</td><td>00:07:12</td><td>未学</td></tr>
</table></body></html>`;

const posts = [];
const mouseLogs = [];
const completed = new Set();   // 模拟“服务端判定学完”的节点
let studyReject = false;       // 模拟“服务端拒绝学时”（need_code=2）
let studyBadJson = false;      // 模拟“登录态掉了”：学时接口返回登录页 HTML 而不是 JSON
const menuFor = nid => {
  const n = parseInt(nid, 10) || 900001;
  return `<a href="/user/node?nodeId=${n - 1}">上一集</a>` +
    `<a href="/user/node?nodeId=${n}">当前集</a>` +
    `<a href="/user/node?nodeId=${n + 1}">下一集</a>`;
};
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (u === '/__complete') { completed.add(req.url.split('?')[1] || ''); res.writeHead(200); res.end('ok'); return; }
  if (u === '/user/node') {
    const nid = (req.url.match(/nodeId=(\d+)/) || [])[1] || '';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(MOCK.replace('__STATE__', completed.has(nid) ? '2' : '0').replace('__MENU__', menuFor(nid)));
    return;
  }
  if (u === '/__reject') { studyReject = req.url.split('?')[1] === '1'; res.writeHead(200); res.end('ok'); return; }
  if (u === '/__badjson') { studyBadJson = req.url.split('?')[1] === '1'; res.writeHead(200); res.end('ok'); return; }
  if (u === '/blank') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<html><body>blank</body></html>'); return; }
  if (u === '/service/nope.png') { res.writeHead(404); res.end('nope'); return; }
  if (req.method === 'POST' && u === '/user/node/study') {
    let b = '';
    req.on('data', c => b += c);
    req.on('end', () => {
      posts.push(b);
      if (studyBadJson) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><body>请先登录</body></html>');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(studyReject
        ? '{"status":false,"need_code":2,"msg":"请完成验证码"}'
        : '{"status":true,"studyId":1}');
    });
    return;
  }
  if (u === '/service/mouse_log') {
    let b = '';
    req.on('data', c => b += c);
    req.on('end', () => { mouseLogs.push(b); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"status":true}'); });
    return;
  }
  if (u === '/test.mp4') { res.writeHead(200, { 'Content-Type': 'video/mp4' }); fs.createReadStream(path.join(__dirname, 'fixture.mp4')).pipe(res); return; }
  if (u === '/service/code') { res.writeHead(200, { 'Content-Type': 'image/png' }); fs.createReadStream(CAPTCHA).pipe(res); return; }
  if (u === '/user/study_record') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(RECORD); return; }
  if (u === '/mo_course/chapter/800001') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(CHAPTER); return; }
  if (u === '/user/login') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(LOGIN); return; }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(MOCK.replace('__STATE__', '0').replace('__MENU__', menuFor('900001')));
});

/* ---------------- assertions ---------------- */
let pass = 0, fail = 0;
function check(name, ok, extra) {
  if (ok) { pass++; console.log('  PASS  ' + name); }
  else { fail++; console.log('  FAIL  ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const PORT = server.address().port;
  const base = `http://127.0.0.1:${PORT}`;

  const browser = await chromium.launch({
    ...launchOptions(), headless: true,
    args: ['--autoplay-policy=no-user-gesture-required']
  });
  const page = await browser.newPage();
  const logs = [];
  page.on('console', m => logs.push(m.text()));
  page.on('pageerror', e => { logs.push('PAGEERROR ' + e.message); });

  const init = `
window.__store = JSON.parse(sessionStorage.getItem('__tzhstore') || 'null') || {};
if (!window.__store.tzh_cfg_v1) window.__store.tzh_cfg_v1 = { ocrKey: 'test-key', ocrBase: '${base}/v1', ocrModel: 'test-model', ocrStyle: 'chat' };
window.__ocrCalls = 0;
window.__refuseNext = 0;
window.__ocrDelay = 0;
window.GM_getValue = function(k, d){ return (k in window.__store) ? window.__store[k] : d; };
window.GM_setValue = function(k, v){ window.__store[k] = v; sessionStorage.setItem('__tzhstore', JSON.stringify(window.__store)); };
window.GM_registerMenuCommand = function(){};
window.GM_xmlhttpRequest = function(o){
  window.__ocrCalls++;
  // 本地 OCR 健康检查打桩（GET /health）
  if (String(o.url || '').indexOf('/health') >= 0) {
    window.__healthCalls = (window.__healthCalls || 0) + 1;
    setTimeout(function(){ o.onload({ status: window.__healthDown ? 503 : 200, responseText: '{"ok":true}' }); }, 20);
    return;
  }
  // 样本采集端点打桩（开发调试开关打开时才会被调用）
  if (String(o.url || '').indexOf('/samples') >= 0) {
    window.__sampleCalls = window.__sampleCalls || [];
    try { window.__sampleCalls.push(JSON.parse(o.data)); } catch (e) { }
    setTimeout(function(){ o.onload({ status: 200, responseText: '{"ok":true}' }); }, 20);
    return;
  }
  // 本地 OCR 服务（ddddocr）打桩
  if (String(o.url || '').indexOf('/ocr') >= 0) {
    window.__localCalls = (window.__localCalls || 0) + 1;
    setTimeout(function(){ o.onload({ status: 200, responseText: JSON.stringify({ text: 'ab12' }) }); }, window.__localDelay || 30);
    return;
  }
  var body = String(o.data || '');
  var isClick = body.indexOf('apple') >= 0;   // 点选提示词里会出现图标名
  var content;
  if (window.__refuseNext > 0) {              // 模拟 GPT-5.x 直接拒答
    window.__refuseNext--;
    content = '抱歉，我无法协助完成这个请求。';
  } else {
    content = isClick ? '[{"x":10,"y":10},{"x":45,"y":20},{"x":80,"y":30}]' : 'ab12';
  }
  var delay = window.__ocrDelay || 30;
  var to = o.timeout || 30000;
  if (delay > to) { setTimeout(function(){ o.ontimeout && o.ontimeout(); }, to); return; }   // 模拟超时
  setTimeout(function(){
    o.onload({ status: 200, responseText: JSON.stringify({ choices: [{ message: { content: content } }] }) });
  }, delay);
};
window.unsafeWindow = window;
${SCRIPT}
`;
  await page.addInitScript({ content: init });
  await page.goto(base + '/user/node?nodeId=900001', { waitUntil: 'load' });
  await sleep(1500);

  console.log('\n== 1. 面板与注入 ==');
  check('面板已创建', await page.evaluate(() => !!document.getElementById('tzh-host')));
  check('仅测试插桩接口可用', await page.evaluate(() => typeof window.__testTzh === 'object'));
  check('播放页被识别', await page.evaluate(() => location.pathname.indexOf('/user/node') === 0));

  console.log('\n== 2. 激活并播放 ==');
  await page.evaluate(() => window.__testTzh.setActive(true));
  await sleep(1200);
  check('已激活', await page.evaluate(() => window.__testTzh.cfg.active === true));
  check('视频正在播放', await page.evaluate(() => { const v = document.querySelector('video'); return !v.paused; }),
    await page.evaluate(() => ({ paused: document.querySelector('video').paused, err: document.querySelector('video').error && document.querySelector('video').error.code })));
  check('已静音', await page.evaluate(() => document.querySelector('video').muted));

  console.log('\n== 3. 学时纠正（站点计时器被节流）==');
  await sleep(11000);
  const stat = await page.evaluate(() => ({ played: window.__testTzh.realPlayedSec() }));
  const last = posts[posts.length - 1] || '';
  const m = last.match(/studyTime=(\d+)/), mr = last.match(/raw=(\d+)/);
  const sent = m ? +m[1] : -1, raw = mr ? +mr[1] : -1;
  console.log(`    真实已播 ${stat.played}s | 站点原始值 ${raw}s | 实际上报 ${sent}s`);
  check('确实上报过', posts.length > 0, posts.length);
  check('上报值被纠正为真实播放秒数', sent >= 6 && sent > raw, { sent, raw });
  check('上报值不超过真实已播', sent <= stat.played + 1, { sent, played: stat.played });

  console.log('\n== 3b. 学时被服务端拒绝时能被检测到 ==');
  await page.evaluate(() => fetch('/__reject?1'));
  await sleep(8000);
  const rej = await page.evaluate(() => window.__testTzh.state());
  console.log('   尝试', rej.studyAttempts, '次，被拒', rej.studyRejects, '次');
  check('检测到 need_code 拒绝', rej.studyRejects >= 1, rej);
  await page.evaluate(() => fetch('/__reject?0'));

  console.log('\n== 4. 图片验证码自动识别（含「模型拒答 → 换提示词重试」）==');
  await page.evaluate(() => { window.__refuseNext = 1; window.__ocrCalls = 0; });
  await page.evaluate(() => window.showCaptcha());
  await sleep(4500);
  const cap = await page.evaluate(() => ({ submit: window.__captchaSubmit, tw: window.__tw, gone: !document.getElementById('capbox'), ocrCalls: window.__ocrCalls }));
  console.log('    提交内容 =', JSON.stringify(cap.submit), ' tw =', JSON.stringify(cap.tw), ' 大模型调用次数 =', cap.ocrCalls);
  check('第一次被拒后自动换了提示词重试', cap.ocrCalls >= 2, cap);
  check('识别并填入并点掉弹窗', cap.submit === 'AB12_', cap);

  console.log('\n== 5. 被暂停后自动恢复 ==');
  await sleep(3500); // 等 captchaBusy 释放（验证码处理后 3 秒内故意不抢播放）
  await page.evaluate(() => document.querySelector('video').pause());
  await sleep(2200);
  check('自动恢复播放', await page.evaluate(() => !document.querySelector('video').paused));

  console.log('\n== 6. 自动下一集：本页链接 ==');
  const n1 = await page.evaluate(() => window.__testTzh.findNextNode());
  check('找到下一集 900002', n1 && n1.next === '900002', n1);

  console.log('\n== 7. 自动下一集：章节页兜底 ==');
  const n2 = await page.evaluate(async () => {
    document.getElementById('menu').remove();
    delete window.__store['tzh_nodes_v1'];
    return await window.__testTzh.findNextNode();
  });
  check('通过章节页兜底找到 900002', n2 && n2.next === '900002', n2);

  console.log('\n== 8. 反作弊屏蔽 ==');
  check('激活时 document.hidden 为 false', await page.evaluate(() => document.hidden === false));
  check('visibilityState = visible', await page.evaluate(() => document.visibilityState === 'visible'));
  check('单标签互斥被屏蔽', await page.evaluate(() => {
    localStorage.setItem('node_play_381000001', '999999');
    return localStorage.getItem('node_play_381000001') === '900001';
  }));

  console.log('\n== 9. 播完 → 等服务端判定「学完」→ 才跳下一集 ==');
  await page.evaluate(() => window.__testTzh.setActive(true));
  await page.evaluate(() => document.querySelector('video').dispatchEvent(new Event('ended')));
  await sleep(4000);
  check('服务端未判定学完时不跳转', /nodeId=900001/.test(page.url()), page.url());
  await page.evaluate(() => fetch('/__complete?900001'));   // 模拟服务端此刻判定学完
  await sleep(8000);
  check('服务端判定学完后跳到下一集 900002', /nodeId=900002/.test(page.url()), page.url());
  check('新页面脚本仍激活', await page.evaluate(() => window.__testTzh && window.__testTzh.cfg.active === true));
  check('配置跨页面持久化（ocrKey 仍在）', await page.evaluate(() => window.__testTzh.cfg.ocrKey === 'test-key'));

  console.log('\n== 9b. 打开已学完的一集 → 自动跳过 ==');
  await page.evaluate(() => fetch('/__complete?900002'));
  await page.goto(base + '/user/node?nodeId=900002', { waitUntil: 'load' });
  await sleep(6000);
  check('已学完的 900002 被跳过到 900003', /nodeId=900003/.test(page.url()), page.url());

  console.log('\n== 11. 鼠标轨迹伪造（反埋点）==');
  const traj = await page.evaluate(() => {
    const a = window.__testTzh.synthMouseTrajectory(140);
    return {
      len: a.length, bounds: window.__testTzh.relBounds(),
      xs: a.filter((_, i) => i % 3 === 0), ys: a.filter((_, i) => i % 3 === 1), ts: a.filter((_, i) => i % 3 === 2)
    };
  });
  check('轨迹是 [x,y,t] 三元组且点数足够', traj.len % 3 === 0 && traj.len >= 360, traj.len);
  check('t 全部落在 [0,20000)（与站点 Date.now()%20000 一致）', traj.ts.every(v => v >= 0 && v < 20000), traj.ts.slice(0, 4));
  check('t 不是同一个值（有真实时间间隔）', new Set(traj.ts).size > traj.ts.length * 0.8, { uniq: new Set(traj.ts).size, total: traj.ts.length });
  check('坐标落在真人可达范围内', traj.xs.every(v => v >= traj.bounds.x0 - 60 && v <= traj.bounds.x1 + 60), { min: Math.min(...traj.xs), max: Math.max(...traj.xs), bounds: traj.bounds });

  // 复刻站点 video.js 里那段记录器，看主动注入的 mousemove 是否被正常采到
  await page.evaluate(() => {
    window.__rec = [];
    const r = document.getElementById('videoContent').getBoundingClientRect();
    document.body.addEventListener('mousemove', function (e) {
      window.__rec.push(Math.round(e.clientX - r.left), Math.round(e.clientY - r.top), new Date().getTime() % 20000);
    });
  });
  await sleep(9000);
  const rec = await page.evaluate(() => ({ n: window.__rec.length, head: window.__rec.slice(0, 6) }));
  check('注入的鼠标移动被站点记录器采到', rec.n >= 30, rec);

  // 出口拦截：丢一条只有 1 个点的轨迹进去
  await page.evaluate(() => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/service/mouse_log');
    xhr.setRequestHeader('Content-Type', 'application/x-www-form-urlencoded');
    xhr.send('g=' + encodeURIComponent(JSON.stringify([1, 2, 3])) + '&nodeId=900001');
  });
  await sleep(1500);
  const mbody = mouseLogs[mouseLogs.length - 1] || '';
  const gm = mbody.match(/(^|&)g=([^&]*)/);
  let garr = null;
  try { garr = JSON.parse(decodeURIComponent(gm[2])); } catch (e) { }
  check('过短的 g 被替换成完整人类轨迹', Array.isArray(garr) && garr.length >= 360, garr ? garr.length : mbody.slice(0, 100));

  console.log('\n== 12. 点选验证码（第三方 widget）==');
  await page.evaluate(() => window.showXcaptcha());
  await sleep(5000);   // captchaWatch 每 2.5s 一轮
  const xc = await page.evaluate(() => ({
    clicks: window.__xcClicks, done: !!window.__xcDone,
    icons: (() => { const r = window.__testTzh.xcRoot(); return r ? window.__testTzh.xcIconNames(r) : null; })(),
    stillThere: !!window.__testTzh.xcRoot()
  }));
  console.log('   图标:', JSON.stringify(xc.icons), ' 记录到的点击:', JSON.stringify(xc.clicks));
  check('从 widget 里读出 3 个目标图标', xc.icons && xc.icons.join(',') === 'apple,car,dog', xc.icons);
  check('按顺序点了 3 次', xc.clicks.length === 3, xc.clicks);
  const near = (p, x, y) => p && Math.abs(p.x - x) <= 2 && Math.abs(p.y - y) <= 2;
  check('offsetX/offsetY 按显示尺寸正确缩放 (30,30)(135,60)(240,90)',
    near(xc.clicks[0], 30, 30) && near(xc.clicks[1], 135, 60) && near(xc.clicks[2], 240, 90), xc.clicks);

  console.log('\n== 12b. 点选验证码逃生舱（第三方已下线时）==');
  await page.evaluate(() => { window.__xcDone = false; window.showXcaptcha(); });
  await sleep(800);
  await page.evaluate(() => window.__testTzh.forceResume());
  await sleep(400);
  check('forceResume 移除 widget 并恢复播放', await page.evaluate(() =>
    !document.querySelector('.xcaptcha') && !document.querySelector('video').paused));

  console.log('\n== 12c. 第三方下线时自动跳过（图片加载不出来）==');
  await page.evaluate(() => { window.__testTzh.setActive(true); window.showXcaptchaDead(); });
  await sleep(13000);   // 阈值 8s + captchaWatch 轮询
  const dead = await page.evaluate(() => ({
    gone: !document.querySelector('.xcaptcha'),
    playing: !document.querySelector('video').paused
  }));
  check('图片加载不出来的点选验证码被自动移除', dead.gone, dead);
  check('并且恢复了播放', dead.playing, dead);

  console.log('\n== 13. 日志导出 ==');
  const diag = await page.evaluate(() => window.__testTzh.diag());
  check('diag() 含环境头（时间/页面/UA）', /诊断/.test(diag) && /时间  :/.test(diag) && /页面  :/.test(diag) && /UA    :/.test(diag));
  check('diag() 含状态与配置（且不泄露 key 明文）', /状态  :/.test(diag) && /配置  :/.test(diag) && !/test-key/.test(diag), diag.slice(0, 200));
  check('diag() 含日志正文', /--- 日志（共 \d+ 条）---/.test(diag) && /脚本已注入/.test(diag), diag.slice(-160));
  check('面板里有「复制全部日志」按钮', await page.evaluate(() => {
    const h = document.getElementById('tzh-host');
    return !!(h && window.__testTzh.uiRoot() && window.__testTzh.uiRoot().getElementById('b_log'));
  }));

  console.log('\n== 13d. 收起态胶囊 / 展开态卡片 ==');
  check('默认是收起的胶囊', await page.evaluate(() =>
    window.__testTzh.uiRoot().getElementById('wrap').classList.contains('min')));
  check('收起时面板隐藏、胶囊可见', await page.evaluate(() => {
    const h = window.__testTzh.uiRoot();
    return getComputedStyle(h.getElementById('panel')).display === 'none'
        && getComputedStyle(h.getElementById('cap')).display !== 'none';
  }));
  check('胶囊显示播放时间与进度条', await page.evaluate(() => {
    const h = window.__testTzh.uiRoot();
    return /\d\d:\d\d\s*\/\s*\d\d:\d\d/.test(h.getElementById('capTime').textContent)
        && h.getElementById('capFill').style.width !== '';
  }));
  check('胶囊按钮能切换激活状态', await page.evaluate(() => {
    const h = window.__testTzh.uiRoot();
    const before = window.__testTzh.cfg.active;
    h.getElementById('capToggle').click();
    const changed = window.__testTzh.cfg.active !== before;
    h.getElementById('capToggle').click();           // 还原
    return changed;
  }));
  check('点 ⚙ 展开为卡片', await page.evaluate(() => {
    const h = window.__testTzh.uiRoot();
    h.getElementById('capGear').click();
    return !h.getElementById('wrap').classList.contains('min')
        && getComputedStyle(h.getElementById('panel')).display !== 'none'
        && getComputedStyle(h.getElementById('cap')).display === 'none';
  }));
  check('展开后是毛玻璃卡片（带开关）', await page.evaluate(() => {
    const h = window.__testTzh.uiRoot();
    const cb = h.getElementById('c_mute');
    const cs = getComputedStyle(cb);
    return cs.appearance === 'none' || cs.webkitAppearance === 'none';
  }));
  check('点 ⌄ 能收起回胶囊', await page.evaluate(() => {
    const h = window.__testTzh.uiRoot();
    h.getElementById('collapse').click();
    return h.getElementById('wrap').classList.contains('min');
  }));
  await page.evaluate(() => window.__testTzh.uiRoot().getElementById('capGear').click());

  console.log('\n== 13c. 面板分组与折叠 ==');
  check('有可折叠分组（验证码识别 / 登录页）', await page.evaluate(() => {
    const h = window.__testTzh.uiRoot();
    return h.querySelectorAll('.sec[data-sec]').length >= 2;
  }));
  check('默认是折叠的（大模型字段不可见）', await page.evaluate(() => {
    const h = window.__testTzh.uiRoot();
    const b = h.querySelector('.sec[data-sec="ocr"] .secbody');
    return getComputedStyle(b).display === 'none';
  }));
  check('点标题能展开', await page.evaluate(() => {
    const h = window.__testTzh.uiRoot();
    const sec = h.querySelector('.sec[data-sec="ocr"]');
    sec.querySelector('.sechd').click();
    return sec.classList.contains('open') && getComputedStyle(sec.querySelector('.secbody')).display !== 'none';
  }));
  check('切成「只用本地 OCR」时隐藏大模型那一组', await page.evaluate(() => {
    const h = window.__testTzh.uiRoot();
    const sel = h.getElementById('c_ocrmode');
    sel.value = 'local'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    const llm = h.querySelector('.llm-only'), loc = h.querySelector('.local-only');
    return llm.style.display === 'none' && loc.style.display !== 'none';
  }));
  check('切回「只用大模型」时反过来', await page.evaluate(() => {
    const h = window.__testTzh.uiRoot();
    const sel = h.getElementById('c_ocrmode');
    sel.value = 'llm'; sel.dispatchEvent(new Event('change', { bubbles: true }));
    const llm = h.querySelector('.llm-only'), loc = h.querySelector('.local-only');
    return llm.style.display !== 'none' && loc.style.display === 'none';
  }));

  console.log('\n== 13b. 登录态掉线检测（学时接口返回 HTML 而不是 JSON）==');
  await page.evaluate(() => fetch('/__badjson?1'));
  await sleep(8000);
  const lost = await page.evaluate(() => ({
    st: window.__testTzh.state(),
    hit: window.__testTzh.logs().some(l => /登录态失效/.test(l))
  }));
  console.log('   尝试', lost.st.studyAttempts, '次，被拒', lost.st.studyRejects, '次');
  check('非 JSON 响应被识别为登录态失效', lost.hit, lost);
  await page.evaluate(() => fetch('/__badjson?0'));

  console.log('\n== 17. 操作生命周期与过期结果 ==');
  await page.evaluate(() => { window.__testTzh.cfg.ocrMode = 'local'; window.__localDelay = 700; window.showCaptcha(); });
  await page.waitForFunction(() => document.getElementById('codeImgVis')?.complete);
  await page.evaluate(() => {
    window.__oldSubmit = window.__captchaSubmit;
    window.__testTzh.handleImageCaptcha();
    document.getElementById('codeImgVis').src = '/service/code?r=replacement';
  });
  await sleep(1100);
  check('本地 OCR 返回后图片已更新，不提交旧结果', await page.evaluate(() =>
    window.__captchaSubmit === window.__oldSubmit && document.querySelector('#capbox input[placeholder]').value === ''));
  await page.evaluate(() => { document.getElementById('capbox')?.remove(); window.__testTzh.cancel(); });
  await sleep(3200);
  await page.evaluate(() => { window.__testTzh.setActive(true); window.showCaptcha(); });
  await page.waitForFunction(() => document.getElementById('codeImgVis')?.complete);
  await page.evaluate(() => {
    window.__testTzh.handleImageCaptcha();
    document.querySelector('#capbox input[placeholder]').value = 'USER';
  });
  await sleep(1100);
  check('保留识别期间的人工输入', await page.evaluate(() => document.querySelector('#capbox input[placeholder]').value === 'USER'));
  await page.evaluate(() => { document.getElementById('capbox')?.remove(); window.__testTzh.cancel(); });
  await sleep(3200);
  await page.evaluate(() => { window.__testTzh.setActive(true); window.showCaptcha(); });
  await page.waitForFunction(() => document.getElementById('codeImgVis')?.complete);
  await page.evaluate(() => { window.__testTzh.handleImageCaptcha(); window.__testTzh.setActive(false); });
  await sleep(1100);
  check('停止后不填入正在请求的结果', await page.evaluate(() => document.querySelector('#capbox input[placeholder]').value === ''));
  check('停止后恢复原生焦点方法', await page.evaluate(() => !Object.hasOwn(document, 'hasFocus')));
  check('页面调试接口不再暴露配置或特权调用', await page.evaluate(() =>
    !window.__tzh.cfg && !window.__tzh.loginTick && Object.isFrozen(window.__tzh.config())));
  await page.evaluate(() => {
    document.getElementById('capbox')?.remove();
    window.__testTzh.cfg.ocrMode = 'llm';
    window.__localDelay = 0;
    window.__testTzh.setActive(true);
  });

  console.log('\n== 18. 验证码样本采集（开发调试开关，默认关）==');
  // captchaBusy 在识别结束后 3 秒才释放；等它而不是赌时间，避免用例互相干扰
  const settleCaptcha = () => page.waitForFunction(() => !window.__testTzh.state().captchaBusy, null, { timeout: 15000 });
  // 注意：提交后 mock 会把整个 #capbox 移除，所以不能用「输入框被填满」判断完成，
  // 要看提交结果是否发生变化。waitForFunction 的第二个参数是 arg，options 在第三个。
  const showAndSolve = async () => {
    const before = await page.evaluate(() => window.__captchaSubmitCount);
    await page.evaluate(() => { document.getElementById('capbox')?.remove(); window.showCaptcha(); });
    await page.waitForFunction(() => { const i = document.getElementById('codeImgVis'); return !!i && i.complete; });
    await page.evaluate(() => window.__testTzh.handleImageCaptcha());
    await page.waitForFunction(prev => window.__captchaSubmitCount > prev, before, { timeout: 10000 });
  };

  await settleCaptcha();
  await page.evaluate(() => {
    window.__sampleCalls = [];
    window.__testTzh.clearSamples();
    window.__testTzh.cfg.ocrSampleLog = false;
    window.__testTzh.cfg.ocrMode = 'local';
    window.__localDelay = 0;
  });
  await showAndSolve();
  check('开关关闭时既不采集也不上报', await page.evaluate(() =>
    window.__testTzh.samples().length === 0 && window.__sampleCalls.length === 0),
    await page.evaluate(() => ({ samples: window.__testTzh.samples().length, posts: window.__sampleCalls.length })));

  await settleCaptcha();
  await page.evaluate(() => { window.__testTzh.clearSamples(); window.__testTzh.cfg.ocrSampleLog = true; });
  await showAndSolve();
  const cap1 = await page.evaluate(() => window.__testTzh.samples());
  console.log('   采集', cap1.length, '张 | 识别 =', cap1[0] && cap1[0].predicted, '| 来源 =', cap1[0] && cap1[0].source);
  check('开启后采集到样本', cap1.length === 1, cap1.length);
  check('样本带识别结果与来源', !!cap1[0] && cap1[0].predicted === 'AB12' && cap1[0].source === 'local',
    cap1[0] && [cap1[0].predicted, cap1[0].source]);
  check('样本保留原始分辨率图片', !!(cap1[0] && /^data:image\/png;base64,/.test(cap1[0].image)),
    cap1[0] && String(cap1[0].image).slice(0, 24));
  const curNode = await page.evaluate(() => (location.search.match(/nodeId=(\d+)/) || [])[1] || '');
  check('样本记录了页面与节点', !!(cap1[0] && cap1[0].page === 'play' && cap1[0].nodeId === curNode && curNode),
    cap1[0] && [cap1[0].page, cap1[0].nodeId, curNode]);
  check('已上报到本地 /samples', await page.evaluate(() =>
    window.__sampleCalls.some(s => s && s.id && s.status === 'recognized')), await page.evaluate(() => window.__sampleCalls.length));

  // 服务端再次索要验证码 → 刚才提交的那张认错了
  await page.evaluate(() => fetch('/__reject?1'));
  await page.waitForFunction(() => window.__testTzh.samples().some(s => s.status === 'rejected'), null, { timeout: 20000 });
  const cap2 = await page.evaluate(() => window.__testTzh.samples());
  console.log('   状态:', cap2.map(s => s.status).join(','), '| 原因:', cap2.filter(s => s.status === 'rejected').map(s => s.reason).join(','));
  check('被服务端判错的那张被标记为误识别', cap2.some(s => s.status === 'rejected'), cap2.map(s => s.status));
  check('误识别样本带原因', cap2.some(s => s.status === 'rejected' && /need_code/.test(s.reason || '')),
    cap2.map(s => s.reason));
  check('误识别状态也回传给了本地服务', await page.evaluate(() =>
    window.__sampleCalls.some(s => s && s.status === 'rejected')));
  await page.evaluate(() => fetch('/__reject?0'));

  check('面板有导出按钮', await page.evaluate(() => !!window.__testTzh.uiRoot().getElementById('b_export')));
  check('面板显示采集计数', await page.evaluate(() =>
    /已采集/.test(window.__testTzh.uiRoot().getElementById('samplehint').textContent)));
  await page.evaluate(() => { window.__testTzh.clearSamples(); window.__testTzh.cfg.ocrSampleLog = false; });
  check('清空后缓冲为空', await page.evaluate(() => window.__testTzh.samples().length === 0));

  console.log('\n== 19. 本地 OCR 服务健康探测 ==');
  await page.evaluate(() => {
    window.__healthDown = false;
    window.__testTzh.cfg.ocrMode = 'auto';
    window.__testTzh.probeLocalOcr(true);
  });
  await sleep(500);
  check('服务在线时状态为 ok', await page.evaluate(() => window.__testTzh.healthState() === 'ok'));
  check('面板显示「本地服务 ✓ 在线」', await page.evaluate(() =>
    /本地服务 ✓ 在线/.test(window.__testTzh.uiRoot().getElementById('ocrstat').textContent)));
  check('在线且当前是大模型模式时会提示可省额度', await page.evaluate(() =>
    window.__testTzh.logs().some(l => /本地 OCR 服务在线|本地 OCR 服务已连接/.test(l))));

  await page.evaluate(() => { window.__healthDown = true; window.__testTzh.probeLocalOcr(true); });
  await sleep(500);
  check('服务离线时状态为 down', await page.evaluate(() => window.__testTzh.healthState() === 'down'));
  check('面板提示会回落大模型', await page.evaluate(() =>
    /回落大模型/.test(window.__testTzh.uiRoot().getElementById('ocrstat').textContent)));
  check('离线时日志给出启动指引', await page.evaluate(() =>
    window.__testTzh.logs().some(l => /start-ocr\.sh/.test(l))));

  await page.evaluate(() => { window.__healthDown = false; window.__testTzh.probeLocalOcr(true); });
  await sleep(400);
  check('面板有「测试连接」按钮', await page.evaluate(() =>
    !!window.__testTzh.uiRoot().getElementById('b_ocrprobe')));
  check('/health 端点由 OCR 地址正确推导', await page.evaluate(() =>
    window.__testTzh.ocrHealthUrl() === 'http://127.0.0.1:8000/health'));

  console.log('\n== 10. 登录页：验证码自动填 + 账号密码「后到」也能自动提交 ==');
  await page.goto(base + '/user/login', { waitUntil: 'load' });
  await sleep(1200);
  await page.evaluate(() => window.__testTzh.setActive(true));
  // 故意先不填账号密码 —— 模拟 Bitwarden 填得比页面加载慢的真实情况
  await sleep(3200);
  const mid = await page.evaluate(() => ({ code: document.getElementById('code').value, submitted: window.__submitted }));
  console.log('   账号密码还没到：#code =', JSON.stringify(mid.code), ' 已提交 =', JSON.stringify(mid.submitted));
  check('账号密码还没到时：先填好验证码、不急着提交', mid.code === 'AB12' && mid.submitted === null, mid);
  // 现在 Bitwarden 把账号密码填进来了
  await page.evaluate(() => {
    document.getElementById('username').value = '202500000001';
    document.getElementById('password').value = 'pw';
  });
  await sleep(2500);
  const lg = await page.evaluate(() => ({ code: document.getElementById('code').value, submitted: window.__submitted }));
  console.log('   账号密码到位后：#code =', JSON.stringify(lg.code), ' 提交时读到的 code =', JSON.stringify(lg.submitted));
  check('账号密码到位后自动提交登录（且带着验证码）', lg.submitted === 'AB12', lg);

  console.log('\n== 10b. 登录成功后自动回到中断的视频页 ==');
  await page.evaluate(() => {
    window.__store['tzh_last_play'] = { url: location.origin + '/user/node?nodeId=900009', at: Date.now() };
    window.__store['tzh_after_login'] = { at: Date.now() };
    sessionStorage.setItem('__tzhstore', JSON.stringify(window.__store));
  });
  await page.goto(base + '/blank', { waitUntil: 'load' });
  await sleep(2500);
  check('自动回到 /user/node?nodeId=900009', /nodeId=900009/.test(page.url()), page.url());

  console.log('\n== 14. 服务端进度查询 ==');
  const prog = await page.evaluate(() => window.__testTzh.fetchProgress());
  console.log('   总计', prog && prog.total, '已学完', prog && prog.done, '剩余秒数', prog && prog.leftSec);
  check('解析出 3 行章节', prog && prog.total === 3, prog && prog.total);
  check('统计出 1 个已学完', prog && prog.done === 1, prog && prog.done);
  check('剩余时长 = 28s + 432s = 460s', prog && prog.leftSec === 460, prog && prog.leftSec);

  console.log('\n== 15. 模型超时：记录失败、不盲目提交、不占用真实尝试额度 ==');
  await page.goto(base + '/user/login', { waitUntil: 'load' });
  await sleep(2500);                                  // 等首轮识别跑完
  await page.evaluate(() => {
    window.__ocrDelay = 5000;            // 模型 5 秒才回
    window.__testTzh.cfg.ocrTimeout = 1200;  // 但我们只等 1.2 秒
    document.getElementById('code').value = '';
  });
  await sleep(2000);                                  // 等 __tzhBusy 释放
  await page.evaluate(() => { window.__testTzh.loginTick(); });   // 不 await，让它异步跑
  await sleep(4000);
  const to = await page.evaluate(() => ({ logs: window.__testTzh.logs(), submitted: window.__submitted }));
  console.log('   最后几条:', to.logs.slice(-3));
  check('记录了「请求超时」', to.logs.some(l => /请求超时/.test(l)), to.logs.slice(-4));
  check('超时不会盲目提交空表单', to.submitted === null, to.submitted);

  console.log('\n== 15b. 识别期间验证码图片被刷新 → 丢弃这次结果 ==');
  await page.goto(base + '/user/login', { waitUntil: 'load' });
  await sleep(2500);
  await page.evaluate(() => {
    window.__ocrDelay = 3000;
    window.__testTzh.cfg.ocrTimeout = 20000;
    document.getElementById('code').value = '';
  });
  await sleep(2000);
  await page.evaluate(() => { window.__testTzh.loginTick(); });
  await sleep(1000);                                  // 识别进行中
  await page.evaluate(() => { document.getElementById('codeImg').src = '/service/code?r=refreshed'; });
  await sleep(3000);
  const rf = await page.evaluate(() => ({ logs: window.__testTzh.logs(), code: document.getElementById('code').value }));
  console.log('   最后几条:', rf.logs.slice(-3));
  check('日志记录了「图片被刷新，丢弃结果」', rf.logs.some(l => /图片被刷新/.test(l)), rf.logs.slice(-4));

  console.log('\n== 16. 本地 OCR 模式（ddddocr 路线）==');
  await page.goto(base + '/user/login', { waitUntil: 'load' });
  await sleep(2500);
  await page.evaluate(() => {
    window.__localCalls = 0;
    window.__testTzh.cfg.ocrMode = 'local';
    window.__testTzh.cfg.ocrLocalUrl = 'http://127.0.0.1:8000/ocr';
    document.getElementById('code').value = '';
  });
  await sleep(2000);
  await page.evaluate(() => { window.__testTzh.loginTick(); });
  await sleep(2500);
  const lo = await page.evaluate(() => ({ code: document.getElementById('code').value, local: window.__localCalls }));
  console.log('   本地 OCR 调用次数 =', lo.local, ' #code =', JSON.stringify(lo.code));
  check('确实走了本地 OCR 服务', lo.local > 0, lo);
  check('本地 OCR 结果被填入', lo.code === 'AB12', lo);

  console.log('\n---- 页面日志（脚本输出）----');
  logs.filter(l => l.indexOf('[网课助手]') >= 0 || l.indexOf('网课助手') >= 0).slice(-14).forEach(l => console.log('   ' + l));
  const errs = logs.filter(l => l.startsWith('PAGEERROR'));
  console.log('\n页面错误:', errs.length ? errs : '无');

  console.log(`\n================  ${pass} passed, ${fail} failed  ================\n`);
  await browser.close();
  server.close();
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error('TEST CRASH', e); process.exit(2); });
