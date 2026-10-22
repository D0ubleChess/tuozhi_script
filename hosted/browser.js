'use strict';
// 浏览器获取策略。核心结论：**不要用 headless**（UA 会带 HeadlessChrome）。
// 三档，按隐蔽性从高到低：
//   1. attach  —— 连你自己已在用的 Chrome（真实 profile / GPU / 登录态），只需一次手动登录
//   2. headed  —— 独立 profile，headed 但窗口移到屏幕外
//   3. headless —— 仅调试用，UA 有 HeadlessChrome 标记，会被识破
const path = require('path');
const os = require('os');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright-core');

const HOME = os.homedir();
const CHROME_CANDIDATES = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  path.join(HOME, 'AppData/Local/Google/Chrome/Application/chrome.exe'),
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
];

function findChrome() {
  const fs = require('fs');
  for (const p of CHROME_CANDIDATES) { try { if (fs.existsSync(p)) return p; } catch (_) { } }
  return null;   // 回退到 Playwright 自带 Chromium
}

/** 连接到用户已手动启动的 Chrome（需带 --remote-debugging-port） */
async function attach(endpoint) {
  const browser = await chromium.connectOverCDP(endpoint);
  const context = browser.contexts()[0] || await browser.newContext();
  return { browser, context, ownsBrowser: false };
}

/** headed 启动，窗口移出屏幕 */
async function launchHeaded({ userDataDir, width = 1280, height = 800 }) {
  const executablePath = findChrome() || undefined;
  const context = await chromium.launchPersistentContext(userDataDir, {
    executablePath,
    headless: false,                       // ← 关键：不要 headless
    channel: !executablePath ? 'chrome' : undefined,
    ignoreDefaultArgs: ['--enable-automation'],
    args: [
      '--disable-blink-features=AutomationControlled',
      `--window-size=${width},${height}`,
      '--window-position=32000,32000',     // 移到可见区域之外
      '--no-first-run',
      '--no-default-browser-check',
    ],
    viewport: { width, height },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  return { browser: context.browser(), context, ownsBrowser: true };
}

/** 仅调试：headless，UA 会暴露 */
async function launchHeadless({ userDataDir }) {
  const context = await chromium.launchPersistentContext(userDataDir, {
    headless: true,
    ignoreDefaultArgs: ['--enable-automation'],
    args: ['--disable-blink-features=AutomationControlled'],
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  return { browser: context.browser(), context, ownsBrowser: true };
}

async function open(config) {
  const mode = config.mode || 'headed';
  const dir = config.userDataDir || path.join(HOME, '.tzh', 'profiles', config.name);
  if (mode === 'attach') return attach(config.cdpEndpoint || 'http://127.0.0.1:9222');
  if (mode === 'headless') return launchHeadless({ userDataDir: dir });
  return launchHeaded({ userDataDir: dir });
}

module.exports = { open, findChrome, CHROME_CANDIDATES };
