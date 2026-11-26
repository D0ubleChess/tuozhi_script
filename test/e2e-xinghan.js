/* 新租户（同源白牌）播放页 DOM 的回归测试。
 *
 * 结构与旧站几乎一致，但有两个必须守住的不同点：
 *   1. 没有 id="courseId" 的元素，只有 input[name="courseId"] —— 走的是 courseIdOf() 的兜底分支
 *   2. 章节项是 .detmain-navlist > .item > a.on，取「下一个兄弟 item」才是下一节
 * 这两个点一旦被改坏，脚本会静默地"找不到下一节"，而不是报错。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const { chromium, launchOptions } = require('./runtime.cjs');
const SOURCE = fs.readFileSync(path.join(__dirname, '..', 'tuozhi-course-helper.user.js'), 'utf8');
const SCRIPT = require('./test-hooks.cjs').instrument(SOURCE);

const NODES = [
    { id: '900001', title: '示例章节一' },
    { id: '900002', title: '示例章节二' },
    { id: '900003', title: '示例章节三' },
    { id: '900004', title: '示例章节四' }
];

function navHtml(currentId) {
    const items = NODES.map(n =>
        `<div class="item"><a href="/user/node?nodeId=${n.id}"${n.id === currentId ? ' class="on"' : ''}>${n.title}</a></div>`
    ).join('');
    return `<div class="detmain-navs">
  <div class="comcurTitle">课程目录</div>
  <div class="detmain-navlist">${items}</div>
</div>`;
}

/** 复刻新租户播放页的关键结构（不含真实内容）。 */
function pageHtml(currentId) {
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>mock tenant play page</title></head><body>
<input type="hidden" id="video-file" value="/test.mp4">
<input type="hidden" id="video-nodeId" value="${currentId}">
<input type="hidden" id="school-id" value="99">
<input type="hidden" id="user-id" value="1000001">
<input type="hidden" id="study-state" value="1">
<input type="hidden" id="sign" value="00000000000000000000000000000000">
<input type="hidden" id="appId" value="0000000000000000">
<input type="hidden" id="nonce" value="00000000000000000000000000000000">
<input type="hidden" id="timestamp" value="1790000000">
<!-- 关键：没有 id="courseId"，只有 name="courseId"（新租户真实结构） -->
<input type="hidden" name="courseId" value="800001">
<input type="hidden" name="nodeId" value="${currentId}">
${navHtml(currentId)}
<div id="videoContent" style="width:320px;height:240px;background:#000">
  <video id="v1" src="/test.mp4" muted playsinline style="width:100%"></video>
</div>
<div id="study-record"></div>
</body></html>`;
}

let pass = 0, fail = 0;
const check = (n, ok, extra) => {
    if (ok) { pass++; console.log('  PASS  ' + n); }
    else { fail++; console.log('  FAIL  ' + n + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
};

(async () => {
    const server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname === '/test.mp4') {
            const f = path.join(__dirname, 'fixture.mp4');
            res.writeHead(200, { 'Content-Type': 'video/mp4' });
            res.end(fs.existsSync(f) ? fs.readFileSync(f) : Buffer.alloc(0));
            return;
        }
        const m = url.pathname.match(/^\/user\/node$/);
        if (m) {
            const id = url.searchParams.get('nodeId') || '900001';
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(pageHtml(id));
            return;
        }
        // 新租户的学习记录：AJAX JSON（服务端不再直出 <table>）
        if (url.pathname === '/user/study_record.json') {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
                status: true,
                list: [
                    { id: '900001', name: '示例章节一', duration: '300', videoDuration: '00:05:00', progress: '0.99', state: '<span style="color:#2bbc66">已学</span>' },
                    { id: '900002', name: '示例章节二', duration: '180', videoDuration: '00:03:00', progress: '0.61', state: '<span style="color:#32a3ff">未学完</span>' },
                    { id: '900003', name: '示例章节三', duration: '0', videoDuration: '00:04:00', progress: '0.00', state: '<span style="color:#999">未学</span>' }
                ],
                pageInfo: { recordsCount: 3 }
            }));
            return;
        }
        // 旧站形态：记录页直出空壳表格（用来验证回退路径不会误判为有效数据）
        if (url.pathname === '/user/study_record') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end('<!DOCTYPE html><html><body><table><tr><td>视频章节名称</td><td>开始时间</td><td>完成时间</td><td>观看次数</td><td>观看时长</td><td>视频时长</td><td>状态</td></tr><tr><td></td><td></td><td></td><td></td><td></td><td></td><td></td></tr></table></body></html>');
            return;
        }
        // 公开课路由：新租户真实结构，只加载公开课播放器，没有学时字段
        if (url.pathname === '/node') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>mock public</title></head><body>
<input type="hidden" id="video-file" value="/test.mp4">
<input type="hidden" id="video-id" value="700002">
<div id="videoContent"><video id="pv" src="/test.mp4" muted playsinline></video></div>
</body></html>`);
            return;
        }
        res.writeHead(404); res.end('not found');
    });

    await new Promise(r => server.listen(0, '127.0.0.1', r));
    const PORT = server.address().port;
    const BASE = `http://127.0.0.1:${PORT}`;

    const browser = await chromium.launch({ ...launchOptions(), headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message));

    const init = `
window.__store = { tzh_cfg_v1: {} };
window.GM_getValue = function(k,d){ return (k in window.__store) ? window.__store[k] : d; };
window.GM_setValue = function(k,v){ window.__store[k] = v; };
window.GM_registerMenuCommand = function(){};
window.GM_xmlhttpRequest = function(){ /* 本测试不触发 OCR */ };
window.unsafeWindow = window;
${SCRIPT}
`;
    await page.addInitScript({ content: init });

    try {
        /* ---------- 1. 中间章节 ---------- */
        console.log('\n== 1. 新租户播放页 /user/node?nodeId=900001 ==');
        await page.goto(BASE + '/user/node?nodeId=900001', { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForTimeout(800);

        check('脚本注入成功（面板已创建）', await page.evaluate(() => !!document.getElementById('tzh-host')));
        check('无 JS 异常', pageErrors.length === 0, pageErrors);

        const s1 = await page.evaluate(() => ({
            nodeId: window.__testTzh.state().nodeId,
            courseId: window.__testTzh.courseIdOf(),
            studyState: window.__testTzh.currentStudyState()
        }));
        check('nodeIdFromUrl 取到 900001', s1.nodeId === '900001', s1);
        check('courseIdOf 走 input[name=courseId] 兜底取到 800001', s1.courseId === '800001', s1);
        check('currentStudyState 取到 1', s1.studyState === '1', s1);

        const next1 = await page.evaluate(() => window.__testTzh.findNextNode());
        check('findNextNode 命中 .detmain-navlist > .item 兄弟节点', next1.next === '900002', next1);
        check('findNextNode 说明了来源', /课程目录下一项/.test(next1.why || ''), next1);

        /* ---------- 2. 中间章节 900002 → 900003 ---------- */
        console.log('\n== 2. 第 2 节 /user/node?nodeId=900002 ==');
        await page.goto(BASE + '/user/node?nodeId=900002', { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForTimeout(600);
        const next2 = await page.evaluate(() => window.__testTzh.findNextNode());
        check('中间节也能正确取到下一节 900003', next2.next === '900003', next2);

        /* ---------- 3. 最后一节 ---------- */
        console.log('\n== 3. 最后一节 /user/node?nodeId=900004 ==');
        await page.goto(BASE + '/user/node?nodeId=900004', { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForTimeout(600);
        const next3 = await page.evaluate(() => window.__testTzh.findNextNode());
        check('最后一节没有下一节', next3.next === null, next3);
        check('最后一节给出明确原因', /最后一集/.test(next3.why || ''), next3);

        /* ---------- 4. 公开课路由不应被当作学时播放页 ---------- */
        console.log('\n== 4. 公开课 /node?courseId=700001&nodeId=700002 ==');
        const before = pageErrors.length;
        await page.goto(BASE + '/node?courseId=700001&nodeId=700002', { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForTimeout(800);
        const pub = await page.evaluate(() => ({
            nodeId: window.__testTzh.state().nodeId,
            paused: document.getElementById('pv').paused,
            coursePosts: typeof window.__posts
        }));
        check('公开课页面不抛异常', pageErrors.length === before, pageErrors.slice(before));
        check('公开课 URL 无 nodeId 参数解析（不会被当成学时节点）', pub.nodeId === '', pub);
        check('公开课不会被自动播放', pub.paused === true, pub);

        /* ---------- 5. 学习记录：JSON 优先、HTML 兜底 ---------- */
        console.log('\n== 5. 学习记录解析 /user/study_record.json ==');
        await page.goto(BASE + '/user/node?nodeId=900001', { waitUntil: 'domcontentloaded', timeout: 20000 });
        await page.waitForTimeout(600);
        const prog = await page.evaluate(async () => {
            const p = await window.__testTzh.fetchProgress();
            return p ? { total: p.total, done: p.done, left: p.left, leftSec: p.leftSec,
                         first: p.rows[0], second: p.rows[1] } : null;
        });
        check('fetchProgress 走通 JSON 接口', !!prog, prog);
        if (prog) {
            check('章节总数 3', prog.total === 3, prog.total);
            check('已学 1 个', prog.done === 1, prog.done);
            check('未完成 2 个', prog.left === 2, prog.left);
            check('剩余秒数 = (180-180) + (240-0) = 240', prog.leftSec === 240, prog.leftSec);
            check('HTML 标签被剥离，状态为「已学」', prog.first.state === '已学', prog.first);
            check('已累计秒数取 duration 字段', prog.first.watched === 300, prog.first.watched);
            check('视频总长由 videoDuration 解析为秒', prog.first.duration === 300, prog.first.duration);
        }

        console.log(`\n================  ${pass} passed, ${fail} failed  ================\n`);
    } finally {
        await browser.close();
        server.close();
    }
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
