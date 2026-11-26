#!/usr/bin/env node
/**
 * 用本机 Chromium 渲染 shell 页并截图，产出 docs/ui-preview/console-dashboard.png。
 *
 * 为什么不用 Electron 的 capturePage：在 --disable-gpu 的受限环境里取不到合成帧
 * （UnknownVizError）。这里渲染的是**同一份** index.html + styles.css + app.js，
 * 只是把 consoleAPI 换成桩数据 —— 界面本身是真的，数据是假的，文件名与文档里都标清楚。
 *
 * 用法：
 *   node tools/shoot-ui.cjs
 *   PLAYWRIGHT_MODULE=... CHROMIUM_PATH=... node tools/shoot-ui.cjs
 */
'use strict';

const path = require('node:path');
const fs = require('node:fs');

const PLAYWRIGHT_MODULE = process.env.PLAYWRIGHT_MODULE
    || '/Users/doublechess/.nvm/versions/node/v24.14.1/lib/node_modules/@playwright/cli/node_modules/playwright-core';
const CHROMIUM_PATH = process.env.CHROMIUM_PATH
    || path.join(process.env.HOME, 'Library/Caches/ms-playwright/chromium-1228/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing');

const ROOT = path.resolve(__dirname, '..');
const SHELL = path.join(ROOT, 'src', 'shell', 'index.html');
const OUT = path.join(ROOT, '..', 'docs', 'ui-preview', 'console-dashboard.png');

/** 桩数据：全部为示例账号，不含任何真实身份信息。 */
const STUB = `
window.consoleAPI = (() => {
    const payload = {
        plugins: [
            { id: 'tuozhi-tuozhikj', name: '拓知课堂', isFallback: false, hasDriver: true },
            { id: 'generic-video', name: '通用网页播放器', isFallback: true, hasDriver: false }
        ],
        accounts: [
            { id: 'a1', name: '示例账号 1', pluginId: 'tuozhi-tuozhikj', pluginName: '拓知课堂', startUrl: 'https://{{school}}.tuozhikj.com/', needsConfig: false, injectError: null },
            { id: 'a2', name: '示例账号 2', pluginId: 'tuozhi-tuozhikj', pluginName: '拓知课堂', startUrl: 'https://{{school}}.tuozhikj.com/', needsConfig: true, injectError: null },
            { id: 'a3', name: '示例账号 3', pluginId: 'generic-video', pluginName: '通用网页播放器', startUrl: 'https://example.invalid/course', needsConfig: false, injectError: '注入失败 → 调试协议未挂载' }
        ]
    };
    const events = [
        { type: 'status', playing: true },
        { type: 'lesson', lesson: { title: '第 12 节 · 示例章节标题' } },
        { type: 'progress', percent: 62.4 }
    ];
    const layout = { view: { x: 220, y: 52, width: 1140, height: 776 }, reason: 'ok' };
    const later = fn => setTimeout(fn, 40);
    return {
        reportContentRect() { },
        getAccounts: () => Promise.resolve(payload),
        getPlugins: () => Promise.resolve({ plugins: payload.plugins, errors: [] }),
        getLayout: () => Promise.resolve(layout),
        selectAccount() { }, showDashboard() { },
        onAccounts(cb) { later(() => cb(payload)); return () => { }; },
        onLayout(cb) { later(() => cb(layout)); return () => { }; },
        onEvent(cb) { later(() => cb({ accountId: 'a1', payload: events[0] })); return () => { }; }
    };
})();
`;

async function main() {
    const { chromium } = require(PLAYWRIGHT_MODULE);
    if (!fs.existsSync(CHROMIUM_PATH)) throw new Error('找不到 Chromium：' + CHROMIUM_PATH);

    const browser = await chromium.launch({
        executablePath: CHROMIUM_PATH,
        args: ['--no-sandbox', '--force-color-profile=srgb', '--font-render-hinting=none']
    });
    const page = await browser.newPage({
        viewport: { width: 1360, height: 828 },
        deviceScaleFactor: 2,
        colorScheme: 'dark'
    });

    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

    await page.addInitScript(STUB);
    await page.goto('file://' + SHELL, { waitUntil: 'load' });
    await page.waitForTimeout(400);

    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    await page.screenshot({ path: OUT, fullPage: false });

    const stats = await page.evaluate(() => ({
        tabs: document.querySelectorAll('.tab').length,
        rows: document.querySelectorAll('.account-row').length,
        api: typeof window.consoleAPI
    }));

    await browser.close();

    if (errors.length) {
        console.error('页面报错：');
        for (const e of errors) console.error('  ' + e);
        process.exit(1);
    }
    console.log(`截图已产出：${path.relative(process.cwd(), OUT)}`);
    console.log(`  标签 ${stats.tabs} 个 · 账号行 ${stats.rows} 行 · consoleAPI=${stats.api}`);
}

main().catch(e => { console.error('失败：' + (e.stack || e.message)); process.exit(1); });
