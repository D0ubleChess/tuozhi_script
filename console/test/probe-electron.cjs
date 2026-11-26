/**
 * 最小探针：验证正确顺序是「先落一个文档 → 再挂 CDP → 再注册脚本 → 再导航」。
 * 之前的错误顺序（先挂 CDP）会让 Page.enable 挂死而不是报错。
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { app, BaseWindow, WebContentsView } = require('electron');

const RUNTIME = path.join(__dirname, '.smoke-runtime');
fs.mkdirSync(RUNTIME, { recursive: true });
app.setPath('userData', path.join(RUNTIME, 'probe-userData'));
app.setPath('cache', path.join(RUNTIME, 'probe-cache'));
app.setPath('temp', path.join(RUNTIME, 'probe-temp'));
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('disable-gpu');
app.disableHardwareAcceleration();

const log = (...a) => console.log('[probe]', ...a);
const withTimeout = (p, ms, label) => Promise.race([
    p, new Promise((_, rej) => setTimeout(() => rej(new Error('超时: ' + label)), ms))
]);

app.whenReady().then(async () => {
    const win = new BaseWindow({ width: 600, height: 400, show: false });
    const view = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true } });
    win.contentView.addChildView(view);

    // 步骤 1：先落一个文档
    try {
        log('第 1 步：loadURL about:blank');
        const loaded = new Promise(r => view.webContents.once('did-finish-load', () => r('ok')));
        view.webContents.loadURL('about:blank').catch(e => log('  loadURL reject:', e.message));
        log('  结果 =', await withTimeout(loaded, 12000, 'about:blank did-finish-load'));
        log('  当前 URL =', JSON.stringify(view.webContents.getURL()));
    } catch (e) { log('  失败:', e.message); }

    // 步骤 2：现在挂 CDP
    try {
        log('第 2 步：attach + Page.enable');
        view.webContents.debugger.attach('1.3');
        log('  attached =', view.webContents.debugger.isAttached());
        await withTimeout(view.webContents.debugger.sendCommand('Page.enable'), 8000, 'Page.enable');
        log('  Page.enable OK');
    } catch (e) { log('  失败:', e.message); }

    // 步骤 3：注册注入脚本
    try {
        log('第 3 步：addScriptToEvaluateOnNewDocument');
        const r = await withTimeout(
            view.webContents.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument',
                { source: 'window.__probe2 = { readyState: document.readyState, url: location.href };' }),
            8000, 'addScript');
        log('  OK id =', r && r.identifier);
    } catch (e) { log('  失败:', e.message); }

    // 步骤 4：导航到真实页面，检查脚本是否在 document-start 生效
    try {
        log('第 4 步：导航到 data: 页面');
        const loaded = new Promise(r => view.webContents.once('did-finish-load', () => r('ok')));
        view.webContents.loadURL('data:text/html,<title>p</title><p>hi</p>').catch(e => log('  loadURL reject:', e.message));
        log('  结果 =', await withTimeout(loaded, 12000, 'data: did-finish-load'));
        const v = await withTimeout(view.webContents.executeJavaScript(
            '({probe: window.__probe2 || null, rs: document.readyState})', true), 8000, 'executeJavaScript');
        log('  注入结果 =', JSON.stringify(v));
        log(v.probe && v.probe.readyState === 'loading'
            ? '  ✅ document-start 生效'
            : '  ❌ document-start 未生效');
    } catch (e) { log('  失败:', e.message); }

    log('=== 探针结束 ===');
    win.destroy();
    app.exit(0);
}).catch(e => { log('未捕获:', e && e.message); app.exit(1); });
