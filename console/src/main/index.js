/**
 * 控制台主进程入口。
 *
 * 职责边界（刻意保持窄）：
 *   - 窗口与视图生命周期        → window-manager.js
 *   - 插件加载与匹配            → plugin-registry.js / match.js
 *   - 注入                      → injector.js
 *   - 出站请求策略              → net-policy.js
 *   - 本文件只做接线 + IPC 入参校验
 *
 * 账号数据的唯一真源是 <userData>/accounts.json。渲染进程不持有任何可写副本。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { app, ipcMain, shell: electronShell } = require('electron');

const { WindowManager } = require('./window-manager.js');
const { PluginRegistry } = require('./plugin-registry.js');
const { Injector } = require('./injector.js');
const { checkRequest, suffixesFromPatterns } = require('./net-policy.js');

const DEBUG_PLUGIN = process.argv.includes('--debug-plugin');
const SMOKE = process.argv.includes('--smoke');
const PLUGINS_DIR = path.join(__dirname, '..', '..', 'plugins');

/* --smoke：把运行期目录收进工作区、不显示窗口、验证完自行退出。
 * 只在自检时使用，正常启动走不到这里。 */
if (SMOKE) {
    const runtime = path.join(__dirname, '..', '..', 'test', '.app-smoke-runtime');
    fs.mkdirSync(runtime, { recursive: true });
    app.setPath('userData', path.join(runtime, 'userData'));
    app.setPath('cache', path.join(runtime, 'cache'));
    app.setPath('temp', path.join(runtime, 'temp'));
    app.commandLine.appendSwitch('no-sandbox');
    app.commandLine.appendSwitch('disable-gpu');
    app.disableHardwareAcceleration();
}

const registry = new PluginRegistry(PLUGINS_DIR).load();
const windowManager = new WindowManager();

/** accountId -> { account, plugin, injector, view } */
const sessions = new Map();
/** webContents.id -> accountId，用于把 preload 发来的消息归到具体账号 */
const senderToAccount = new Map();

let accountsFile = null;

/* ---------------- 账号文件 ---------------- */

function ensureAccountsFile() {
    const dir = app.getPath('userData');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'accounts.json');
    if (!fs.existsSync(file)) {
        // 仓库只带示例，首次启动复制成可用配置，这样"配置不入库"与"开箱能跑"不冲突
        const example = path.join(__dirname, '..', '..', 'accounts.example.json');
        if (fs.existsSync(example)) fs.copyFileSync(example, file);
        else fs.writeFileSync(file, JSON.stringify({ version: 1, accounts: [] }, null, 2), 'utf8');
    }
    accountsFile = file;
    return file;
}

function readAccounts() {
    try {
        const raw = JSON.parse(fs.readFileSync(accountsFile, 'utf8'));
        const list = Array.isArray(raw.accounts) ? raw.accounts : [];
        return list.filter(a => a && typeof a.id === 'string' && a.id);
    } catch (e) {
        console.error('accounts.json 读取失败：', e.message);
        return [];
    }
}

let saveTimer = null;
function saveAccounts(list) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
        try {
            const body = JSON.stringify({ version: 1, accounts: list }, null, 2);
            const tmp = accountsFile + '.tmp';
            fs.writeFileSync(tmp, body, 'utf8');
            fs.renameSync(tmp, accountsFile);       // 原子替换，避免写一半断电留下半截 JSON
        } catch (e) {
            console.error('accounts.json 写入失败：', e.message);
        }
    }, 200);
}

/* ---------------- 账号 → 视图 ---------------- */

const needsConfig = url => !url || /[{}]|<[^>]*>|\{\{/.test(String(url));

function pickPlugin(account) {
    if (account.pluginId) {
        const p = registry.get(account.pluginId);
        if (p) return { plugin: p, reason: 'explicit' };
    }
    if (account.startUrl && !needsConfig(account.startUrl)) {
        const r = registry.resolve(account.startUrl);
        if (r.plugin) return { plugin: r.plugin, reason: r.reason };
    }
    const fallback = registry.list().find(p => p.isFallback);
    return fallback ? { plugin: registry.get(fallback.id), reason: 'fallback' } : { plugin: null, reason: 'none' };
}

/**
 * 读插件文件。ref 是 { file, dir } —— dir 是**声明该文件的那个插件**的目录，
 * 继承场景下它可能不是当前插件的目录，所以不能拿 plugin._dir 去拼。
 */
function readPluginFile(plugin, ref) {
    if (!ref) return null;
    const full = path.join(ref.dir, ref.file);
    if (!PluginRegistry.assertInside(ref.dir, full)) {
        throw new Error(`插件 ${plugin.id} 的文件路径逃出声明目录：${ref.file}`);
    }
    return fs.readFileSync(full, 'utf8');
}

async function openAccount(account) {
    if (sessions.has(account.id)) return sessions.get(account.id);

    const { plugin } = pickPlugin(account);
    const view = windowManager.addAccount(account);
    senderToAccount.set(view.webContents.id, account.id);

    const session = {
        account, plugin, view,
        injector: null,
        needsConfig: needsConfig(account.startUrl),
        injectError: null,
        httpPolicy: {
            // 该账号能出站到哪：所属平台域 + 环回（本地 OCR）
            suffixes: plugin ? suffixesFromPatterns(plugin.match) : [],
            origins: [],
            allowLoopback: true
        }
    };
    sessions.set(account.id, session);

    if (plugin && (plugin._driverRef || plugin._engineRef)) {
        try {
            const injector = new Injector(view.webContents, { degraded: DEBUG_PLUGIN });
            await injector.install({
                patterns: plugin.match,
                // 账号级开关（accounts.json 的 toggles）是驱动配置的初始值；
                // engineStore 是运行期落盘值（GM_setValue / 将来 UI 写入），优先级更高。
                // 两者合并后再注入，否则插件声明了 toggles 也不会生效。
                store: Object.assign({}, account.toggles || {}, account.engineStore || {}),
                // 身份必须由注入方告诉驱动：同一份驱动会被多个租户插件共用，
                // 驱动里写死 id 会让子插件在日志和事件里冒充父插件。
                pluginMeta: { id: plugin.id, version: plugin.version },
                engineSource: readPluginFile(plugin, plugin._engineRef),
                driverSource: readPluginFile(plugin, plugin._driverRef)
            });
            session.injector = injector;
            session.injectError = injector.error;
            if (injector.error) console.error(`[${account.id}] ${injector.error}`);
        } catch (e) {
            session.injectError = '注入准备失败：' + e.message;
            console.error(`[${account.id}] ${session.injectError}`);
        }
    }

    if (!session.needsConfig) {
        // 注入必须发生在首次导航之前，否则第一份文档拿不到驱动
        view.webContents.loadURL(account.startUrl).catch(e => {
            console.error(`[${account.id}] 打开失败：`, e.message);
        });
    }

    // 只允许内嵌视图在自己的平台域内跳转，外链交给系统浏览器
    view.webContents.setWindowOpenHandler(({ url }) => {
        if (plugin && registry.resolve(url).plugin && registry.resolve(url).plugin.id === plugin.id) {
            return { action: 'allow' };
        }
        electronShell.openExternal(url).catch(() => { });
        return { action: 'deny' };
    });

    return session;
}

function accountPayload() {
    return {
        accounts: readAccounts().map(a => {
            const s = sessions.get(a.id);
            return {
                id: a.id,
                name: a.name || a.id,
                pluginId: s && s.plugin ? s.plugin.id : (a.pluginId || ''),
                pluginName: s && s.plugin ? s.plugin.name : '',
                startUrl: a.startUrl || '',
                needsConfig: needsConfig(a.startUrl),
                injectError: s ? s.injectError : null,
                toggles: s && s.plugin ? (s.plugin._toggles || []) : []
            };
        }),
        plugins: registry.list(),
        registryErrors: registry.errors
    };
}

function pushAccounts() {
    if (!windowManager.shellView) return;
    windowManager.shellView.webContents.send('shell:accounts', accountPayload());
}

function pushLayout() {
    if (!windowManager.shellView) return;
    windowManager.shellView.webContents.send('shell:layout', windowManager.lastLayout);
}

/* ---------------- IPC ---------------- */

function accountOf(event) {
    const id = senderToAccount.get(event.sender.id);
    return id ? sessions.get(id) : null;
}

ipcMain.on('shell:content-rect', (event, rect) => {
    if (event.sender !== windowManager.shellView?.webContents) return;   // 只信 shell 自己
    windowManager.setContentRect(rect, 'shell');
    pushLayout();
});

ipcMain.handle('shell:get-accounts', () => accountPayload());
ipcMain.handle('shell:get-plugins', () => ({ plugins: registry.list(), errors: registry.errors }));
ipcMain.handle('shell:get-layout', () => windowManager.debugLayout());

ipcMain.on('shell:select-account', (event, id) => {
    if (event.sender !== windowManager.shellView?.webContents) return;
    if (!sessions.has(id)) return;
    windowManager.selectAccount(id);
    pushLayout();
});

ipcMain.on('shell:dashboard', (event) => {
    if (event.sender !== windowManager.shellView?.webContents) return;
    windowManager.showDashboard();
    pushLayout();
});

ipcMain.on('account:emit', (event, payload) => {
    const session = accountOf(event);
    if (!session || !payload || typeof payload !== 'object') return;
    if (!windowManager.shellView) return;
    const type = String(payload.type || '');
    if (!['status', 'lesson', 'progress', 'captcha', 'error', 'log'].includes(type)) return;
    windowManager.shellView.webContents.send('shell:event', {
        accountId: session.account.id,
        payload: { ...payload, type }
    });
});

ipcMain.on('account:store-set', (event, { key, value } = {}) => {
    const session = accountOf(event);
    if (!session || typeof key !== 'string') return;
    // 引擎的 GM_setValue 落在账号档案里，跟账号走而不是跟分区走，
    // 这样删掉分区（退出登录）不会连带丢掉开关配置。
    const list = readAccounts();
    const target = list.find(a => a.id === session.account.id);
    if (!target) return;
    target.engineStore = Object.assign({}, target.engineStore, { [key]: value });
    saveAccounts(list);
});

ipcMain.handle('account:http-request', async (event, req) => {
    const session = accountOf(event);
    if (!session) return { ok: false, reason: 'unknown-account' };
    if (!req || typeof req.url !== 'string') return { ok: false, reason: 'bad-request' };

    const verdict = checkRequest(req.url, session.httpPolicy);
    if (!verdict.allowed) {
        console.warn(`[${session.account.id}] 出站拦截 ${req.url} (${verdict.reason})`);
        return { ok: false, reason: 'blocked:' + verdict.reason };
    }

    const timeout = Math.min(Math.max(Number(req.timeout) || 30000, 1000), 120000);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
        const res = await fetch(req.url, {
            method: req.method || 'GET',
            headers: req.headers || {},
            body: req.method === 'GET' || req.method === 'HEAD' ? undefined : req.data,
            signal: ctrl.signal,
            redirect: 'follow'
        });
        const body = await res.text();
        return { ok: true, status: res.status, body };
    } catch (e) {
        if (e && e.name === 'AbortError') return { ok: false, reason: 'timeout' };
        return { ok: false, reason: 'network:' + (e && e.message ? e.message : 'unknown') };
    } finally {
        clearTimeout(timer);
    }
});

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** --smoke 自检：把启动链路的可观测事实摊开，跑完退出，不留窗口。 */
async function runSmokeChecks() {
    const results = [];
    const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail });

    check('插件清单加载无错误', registry.errors.length === 0, JSON.stringify(registry.errors));
    check('插件数量 >= 3', registry.list().length >= 3, String(registry.list().length));

    const list = readAccounts();
    check('accounts.json 已从示例初始化', list.length >= 3, String(list.length));
    check('每个账号都建了会话', sessions.size === list.length, `${sessions.size}/${list.length}`);
    check('没有插件因继承链解析失败被移除',
        registry.list().every(p => !p.extends || p.hasDriver),
        JSON.stringify(registry.list().filter(p => p.extends && !p.hasDriver)));

    const tzh = list.find(a => a.pluginId === 'tuozhi-tuozhikj');
    if (tzh) {
        const s = sessions.get(tzh.id);
        check('拓知账号匹配到引擎型插件', s && s.plugin && s.plugin.id === 'tuozhi-tuozhikj', s && s.plugin && s.plugin.id);
        check('拓知账号注入 4 段脚本（plugin/store/engine/driver）',
            s && s.injector && s.injector.status().scriptCount === 4,
            s && s.injector ? JSON.stringify(s.injector.status()) : 'no-injector');
        check('拓知账号注入无错误', s && s.injector && !s.injector.status().error,
            s && s.injector ? String(s.injector.status().error) : 'no-injector');
        check('未配置入口地址时被标记为待填，不会盲目导航', s && s.needsConfig === true, String(s && s.needsConfig));
    }

    // 同源白牌部署：只写一份 manifest + extends，不复制驱动代码。
    // 这几条守的是「继承来的文件真的来自父插件目录」，而不只是名字对得上。
    const xh = list.find(a => a.pluginId === 'xinghan-course');
    if (xh) {
        const s = sessions.get(xh.id);
        check('白牌账号匹配到实例型插件', s && s.plugin && s.plugin.id === 'xinghan-course', s && s.plugin && s.plugin.id);
        check('白牌插件继承了拓知的驱动（不是自己目录里的同名文件）',
            s && s.plugin && s.plugin._driverRef && s.plugin._driverRef.dir.endsWith('tuozhi-tuozhikj'),
            s && s.plugin && s.plugin._driverRef ? s.plugin._driverRef.dir : 'no-ref');
        check('白牌插件继承到 19 个开关', s && s.plugin && s.plugin._toggles.length === 19,
            s && s.plugin ? String(s.plugin._toggles.length) : 'no-plugin');
        check('白牌账号同样注入 4 段脚本且无错误',
            s && s.injector && s.injector.status().scriptCount === 4 && !s.injector.status().error,
            s && s.injector ? JSON.stringify(s.injector.status()) : 'no-injector');
    } else {
        check('示例账号里包含白牌部署账号', false, '未找到 pluginId=xinghan-course 的账号');
    }

    // 独立前端：手写 driver，无 engine，因此是 3 段注入（plugin/store/driver）。
    const hq = list.find(a => a.pluginId === 'haiqi-course');
    if (hq) {
        const s = sessions.get(hq.id);
        check('独立前端账号匹配到 haiqi-course', s && s.plugin && s.plugin.id === 'haiqi-course', s && s.plugin && s.plugin.id);
        check('独立前端插件带 6 个开关', s && s.plugin && s.plugin._toggles.length === 6,
            s && s.plugin ? String(s.plugin._toggles.length) : 'no-plugin');
        check('独立前端账号注入 3 段脚本（plugin/store/driver）且无错误',
            s && s.injector && s.injector.status().scriptCount === 3 && !s.injector.status().error,
            s && s.injector ? JSON.stringify(s.injector.status()) : 'no-injector');
    } else {
        check('示例账号里包含独立前端账号', false, '未找到 pluginId=haiqi-course 的账号');
    }

    // 等 shell 用 getBoundingClientRect 上报内容区（它自己会 rAF + ResizeObserver）
    for (let i = 0; i < 60 && windowManager.contentRect.width <= 0; i++) await sleep(100);
    let rect = windowManager.contentRect;

    // 没上报时把 shell 内部状态摊出来，避免瞎猜
    let shellInfo = null;
    if (rect.width <= 0) {
        try {
            shellInfo = await windowManager.shellView.webContents.executeJavaScript(`(() => {
                const s = document.getElementById('stage');
                const r = s ? s.getBoundingClientRect() : null;
                return {
                    hasAPI: typeof window.consoleAPI,
                    stageRect: r ? { x: r.left, y: r.top, width: r.width, height: r.height } : null,
                    scriptCount: document.querySelectorAll('script').length,
                    bodyChildren: document.body ? document.body.children.length : -1,
                    inner: { w: window.innerWidth, h: window.innerHeight }
                };
            })()`, true);
        } catch (e) { shellInfo = { error: e.message }; }
        check('shell 已上报内容区矩形', false, JSON.stringify(shellInfo));
    } else {
        check('shell 已上报内容区矩形', true, JSON.stringify(rect));
    }

    const layout = windowManager.relayout('smoke');
    const size = windowManager.getContentSize();
    check('shell 视图铺满窗口',
        layout && layout.shell.width === Math.round(size.width) && layout.shell.height === Math.round(size.height),
        JSON.stringify(layout && layout.shell) + ' vs ' + JSON.stringify(size));

    // 内容区应当落在侧边栏右侧、顶栏之下
    check('内容区在侧边栏右侧', rect.x > 0, String(rect.x));
    check('内容区在顶栏下方', rect.y > 0, String(rect.y));

    // 选中账号后，账号视图的 bounds 必须与内容区一致
    if (tzh) {
        windowManager.selectAccount(tzh.id);
        const l2 = windowManager.lastLayout;
        check('选中账号后视图 bounds 与内容区一致',
            l2 && l2.visible && l2.view &&
            l2.view.x === Math.round(rect.x) && l2.view.y === Math.round(rect.y) &&
            l2.view.width === Math.round(rect.width) && l2.view.height === Math.round(rect.height),
            JSON.stringify(l2 && l2.view));
        windowManager.showDashboard();
    }

    // 界面截图不在这里做：--disable-gpu 的环境下 capturePage 取不到合成帧（UnknownVizError）。
    // 出图交给 tools/shoot-ui.cjs，用本机 Chromium 渲染同一份 HTML。

    for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  → ' + r.detail : ''}`);
    const failed = results.filter(r => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} 通过`);
    app.exit(failed ? 1 : 0);
}

/* ---------------- 启动 ---------------- */

app.whenReady().then(async () => {
    // 自检用的是临时 userData，必须每次从示例重建，否则改过 accounts.example.json
    // 之后自检仍会读到上一次的旧副本，看起来像"新账号没生效"。
    if (SMOKE && accountsFile === null) {
        try { fs.rmSync(path.join(app.getPath('userData'), 'accounts.json'), { force: true }); } catch (_) { }
    }
    ensureAccountsFile();
    windowManager.create({ show: !SMOKE });

    // shell 加载完再开账号视图，避免账号视图先于内容区矩形出现、闪一下再归位
    windowManager.shellView.webContents.once('did-finish-load', async () => {
        pushAccounts();
        const list = readAccounts();
        for (const a of list) {
            try { await openAccount(a); } catch (e) { console.error(`[${a.id}] 打开失败：`, e.message); }
        }
        windowManager.showDashboard();
        pushLayout();
        pushAccounts();

        if (SMOKE) {
            try { await runSmokeChecks(); } catch (e) {
                console.error('自检异常：' + (e.stack || e.message));
                app.exit(1);
            }
        }
    });

    if (registry.errors.length) {
        for (const e of registry.errors) console.error(`插件错误 [${e.id}] ${e.message}`);
    }
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
    if (!windowManager.win) {
        windowManager.create();
        windowManager.shellView.webContents.once('did-finish-load', () => {
            pushAccounts();
            for (const a of readAccounts()) openAccount(a).catch(() => { });
            windowManager.showDashboard();
        });
    }
});

app.on('before-quit', async () => {
    for (const s of sessions.values()) {
        try { if (s.injector) await s.injector.uninstall(); } catch (_) { }
    }
});

module.exports = { registry, windowManager };
