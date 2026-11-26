/**
 * 注入机制的集成冒烟测试。必须用 electron 运行：
 *
 *   ./node_modules/.bin/electron test/smoke-electron.cjs
 *
 * 它验证的是单元测试无法覆盖的三件事，也正是整个方案里最容易翻车的部分：
 *   1. 调试协议挂得上，且注入真的发生在 **document-start**（document.readyState === 'loading'）
 *   2. 守卫真的会拦住"跳到别的站点"—— 同一 webContents 换到不匹配的 URL 后，主体不执行
 *   3. 配置快照在引擎执行时已经同步可读（这是 GM_getValue 垫片能成立的前提）
 *
 * 窗口全程 show:false，跑完自行退出，不留窗口。
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { app, BaseWindow, WebContentsView } = require('electron');
const { Injector } = require('../src/main/injector.js');

/* 把 Electron 自己的运行期目录全部收进工作区，避免污染 ~/Library/Application Support。
 * --no-sandbox / --disable-gpu 是"在受限沙箱里跑测试"的妥协，不是应用默认值：
 * 应用正常启动时不该带这两个开关。 */
const RUNTIME = path.join(__dirname, '.smoke-runtime');
fs.mkdirSync(RUNTIME, { recursive: true });
app.setPath('userData', path.join(RUNTIME, 'userData'));
app.setPath('cache', path.join(RUNTIME, 'cache'));
app.setPath('temp', path.join(RUNTIME, 'temp'));
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
app.commandLine.appendSwitch('disable-dev-shm-usage');
app.disableHardwareAcceleration();

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail });

function startServer(html) {
    return new Promise(resolve => {
        const server = http.createServer((req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(html);
        });
        server.listen(0, '127.0.0.1', () => {
            resolve({ server, port: server.address().port, url: `http://127.0.0.1:${server.address().port}/` });
        });
    });
}

const ENGINE = `window.__probe = { readyState: document.readyState, url: location.href, at: Date.now() };`;
const DRIVER = `window.__driver = { readyState: document.readyState };`;

function once(wc, event, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('等待 ' + event + ' 超时')), timeoutMs);
        wc.once(event, (...args) => { clearTimeout(timer); resolve(args); });
    });
}

const keepAlive = [];

async function main() {
    const pageHtml = '<!DOCTYPE html><html><head><title>probe</title></head><body><p>probe</p></body></html>';
    const a = await startServer(pageHtml);
    const b = await startServer(pageHtml);
    keepAlive.push(a.server, b.server);

    const win = new BaseWindow({ width: 800, height: 600, show: false });

    // ---- 场景 1：URL 命中，验证 document-start 与配置快照 ----
    const view1 = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true } });
    win.contentView.addChildView(view1);
    view1.setBounds({ x: 0, y: 0, width: 800, height: 600 });

    const inj1 = new Injector(view1.webContents);
    await inj1.install({
        patterns: [a.url + '*'],
        store: { tzh_cfg_v1: { mute: true, speed: 2.5 } },
        engineSource: ENGINE,
        driverSource: DRIVER
    });

    check('调试协议已挂载', inj1.status().attached, JSON.stringify(inj1.status()));
    check('注册了 4 段注入脚本（plugin/store/engine/driver）', inj1.status().scriptCount === 4, String(inj1.status().scriptCount));

    const loaded1 = once(view1.webContents, 'did-finish-load');
    view1.webContents.loadURL(a.url);
    await loaded1;

    const probe1 = await view1.webContents.executeJavaScript(`({
        probe: window.__probe || null,
        driver: window.__driver || null,
        store: window.__cphStore || null,
        finalReadyState: document.readyState
    })`, true);

    check('引擎已执行', !!probe1.probe, JSON.stringify(probe1.probe));
    check('注入发生在 document-start（引擎看到的 readyState 是 loading）',
        probe1.probe && probe1.probe.readyState === 'loading',
        probe1.probe && probe1.probe.readyState);
    check('页面加载完成时 readyState 已是 complete',
        probe1.finalReadyState === 'complete', probe1.finalReadyState);
    check('驱动已执行', !!probe1.driver, JSON.stringify(probe1.driver));
    check('配置快照在引擎执行时已可读',
        probe1.store && probe1.store.tzh_cfg_v1 && probe1.store.tzh_cfg_v1.speed === 2.5,
        JSON.stringify(probe1.store));

    // ---- 场景 2：同一 webContents 跳到不匹配的 URL，守卫必须拦住 ----
    const loaded2 = once(view1.webContents, 'did-finish-load');
    view1.webContents.loadURL(b.url);
    await loaded2;
    const probe2 = await view1.webContents.executeJavaScript(
        `({ probe: window.__probe || null, store: window.__cphStore || null })`, true);

    check('换到不匹配的站点后引擎不再执行',
        probe2.probe === null, JSON.stringify(probe2.probe));
    // 快照里可能有 ocrKey 这类凭据，必须与引擎受同一道守卫管辖
    check('配置快照不落到不匹配的站点上',
        probe2.store === null, JSON.stringify(probe2.store));

    await inj1.uninstall();
    check('卸载后调试协议已脱离', inj1.status().attached === false, JSON.stringify(inj1.status()));

    // ---- 场景 3：两个独立 view 互不干扰（多账号的基本前提）----
    const view2 = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true } });
    win.contentView.addChildView(view2);
    const inj2 = new Injector(view2.webContents);
    await inj2.install({ patterns: [a.url + '*'], store: { who: 'second' }, engineSource: `window.__who = window.__cphStore && window.__cphStore.who;` });
    const loaded3 = once(view2.webContents, 'did-finish-load');
    view2.webContents.loadURL(a.url);
    await loaded3;
    const who = await view2.webContents.executeJavaScript('window.__who || null', true);
    check('第二个 view 用自己的配置快照', who === 'second', String(who));
    await inj2.uninstall();

    win.destroy();
}

app.whenReady().then(async () => {
    const hardStop = setTimeout(() => {
        console.error('\n冒烟测试超时，强制退出');
        app.exit(1);
    }, 60000);

    let fatal = null;
    try { await main(); } catch (e) { fatal = e; }
    clearTimeout(hardStop);

    for (const server of keepAlive) { try { server.close(); } catch (_) { } }

    const failed = results.filter(r => !r.ok);
    for (const r of results) {
        console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  → ' + r.detail : ''}`);
    }
    if (fatal) console.error('\n致命错误：' + (fatal.stack || fatal.message));
    console.log(`\n${results.length - failed.length}/${results.length} 通过`);

    app.exit(fatal || failed.length ? 1 : 0);
});
