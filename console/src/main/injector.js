/**
 * 页面注入。
 *
 * 三件事必须同时成立，否则驱动会在错误的页面里跑、或者干脆挂死：
 *
 * 1. **顺序**：新建的 WebContentsView 在首次导航之前没有渲染目标。
 *    此时 CDP 命令不是报错而是**挂死**（实测 Page.enable 永不返回），
 *    所以必须先落一个 about:blank 把目标实体化，再挂调试协议。
 *    本文件用 ensureDocument() 把这条顺序固化，不依赖调用方的自觉。
 *
 * 2. **document-start**：引擎在 DOM 就绪前就要挂监听，所以走
 *    Page.addScriptToEvaluateOnNewDocument，而不是 dom-ready 之后 executeJavaScript。
 *
 * 3. **每次导航都重新判定 URL**：addScriptToEvaluateOnNewDocument 对该 webContents 的
 *    后续所有文档生效，包括跳到别的站点。注入源里的前置守卫负责不匹配就 return，
 *    配置快照（可能含 OCR 凭据）同样受这道守卫管辖。
 */
'use strict';

const { matchToRegExp } = require('./match.js');

const DEBUGGER_PROTOCOL = '1.3';
/** 任何一条 CDP 命令都不允许无限等待 —— 挂死比失败难查得多。 */
const CDP_TIMEOUT = 10000;
/** 实体化目标时等文档就绪的上限。 */
const DOCUMENT_TIMEOUT = 8000;

function withTimeout(promise, ms, label) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label + ' 超时（' + ms + 'ms）')), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** 把一组 match 模式编译成注入源里的守卫代码。语义与主进程共用 match.js。 */
function buildGuard(patterns) {
    const sources = (patterns || []).map(p => {
        try { return matchToRegExp(p).source; } catch (_) { return null; }
    }).filter(Boolean);
    return `var __cphRules = ${JSON.stringify(sources)}.map(function (s) { return new RegExp(s); });
if (!__cphRules.some(function (r) { return r.test(location.href); })) { return; }`;
}

function wrapGuard(body, patterns) {
    return `(function () {\n'use strict';\n${buildGuard(patterns)}\ntry {\n${body}\n} catch (e) { try { console.error('[console] 注入脚本异常', e); } catch (_) {} }\n})();\n`;
}

class Injector {
    /**
     * @param {Electron.WebContents} webContents
     * @param {{ degraded?: boolean }} options degraded=true 时不占用调试协议（与 DevTools 冲突时用）
     */
    constructor(webContents, options = {}) {
        this.wc = webContents;
        this.degraded = !!options.degraded;
        this.scripts = [];        // 已注册的注入脚本 id，便于卸载
        this.attached = false;
        this.error = null;
    }

    get dbg() { return this.wc.debugger; }

    async _command(method, params, timeoutMs = CDP_TIMEOUT) {
        return withTimeout(this.dbg.sendCommand(method, params), timeoutMs, method);
    }

    /**
     * 确保 webContents 上已经有文档。
     * 没有文档时 CDP 的 Page.* 命令会挂死（实测 10s 无返回），必须先实体化目标。
     */
    async ensureDocument() {
        if (this.wc.isDestroyed()) throw new Error('webContents 已销毁');
        if (this.wc.getURL()) return false;          // 已有文档，不需要额外动作

        await withTimeout(new Promise(resolve => {
            const done = () => resolve();
            const timer = setTimeout(done, DOCUMENT_TIMEOUT);
            this.wc.once('did-finish-load', () => { clearTimeout(timer); done(); });
            this.wc.once('did-fail-load', () => { clearTimeout(timer); done(); });
            this.wc.loadURL('about:blank').catch(() => done());
        }), DOCUMENT_TIMEOUT + 1000, 'about:blank 加载');
        return true;
    }

    async attach() {
        if (this.degraded) return false;
        if (this.wc.isDestroyed()) { this.error = 'webContents 已销毁，无法注入'; return false; }
        try {
            await this.ensureDocument();             // 必须早于任何 CDP 命令
            if (!this.dbg.isAttached()) this.dbg.attach(DEBUGGER_PROTOCOL);
            this.attached = true;
            await this._command('Page.enable');
            return true;
        } catch (e) {
            this.error = '调试协议挂载失败：' + e.message + '（手动打开 DevTools 会占用它）';
            return false;
        }
    }

    /**
     * 注册注入。顺序固定：插件身份 → 配置快照 → 引擎 → 驱动。
     * 分开注册而不是拼成一大段：任何一段抛异常不会连带另外几段不执行。
     */
    async install({ patterns, store, pluginMeta, engineSource, driverSource }) {
        await this.attach();

        const parts = [];
        // 插件身份：同一份驱动会被多个租户插件共用，驱动必须知道「我这次是谁」。
        parts.push({
            name: 'plugin',
            source: wrapGuard(
                `window.__cphPlugin = Object.freeze(${JSON.stringify({
                    id: (pluginMeta && pluginMeta.id) || 'unknown',
                    version: (pluginMeta && pluginMeta.version) || '0.0.0'
                })});`,
                patterns
            )
        });
        // 配置快照紧随其后，引擎在顶层同步读它。
        // 它同样要过守卫：快照里可能含有 ocrKey / ocrLocalToken 这类凭据，
        // 如果不加守卫，用户从学习页点任何外链跳走，这份快照就会跟着落到那个站点上。
        parts.push({
            name: 'store',
            source: wrapGuard(
                `window.__cphStore = Object.assign(Object.create(null), ${JSON.stringify(store || {})});`,
                patterns
            )
        });
        if (engineSource) parts.push({ name: 'engine', source: wrapGuard(engineSource, patterns) });
        if (driverSource) parts.push({ name: 'driver', source: wrapGuard(driverSource, patterns) });

        if (this.degraded) {
            await this._installDegraded(parts);
            return this;
        }

        const failures = [];
        for (const part of parts) {
            if (!this.attached) { failures.push(`${part.name}: 调试协议未挂载`); continue; }
            try {
                const r = await this._command('Page.addScriptToEvaluateOnNewDocument', { source: part.source });
                if (r && r.identifier) this.scripts.push(r.identifier);
                else failures.push(`${part.name}: 未返回 identifier`);
            } catch (e) {
                failures.push(`${part.name}: ${e.message}`);
            }
        }
        // 不能只记最后一条错误 —— 那样前两段失败会被静默掩盖
        if (failures.length) this.error = '注入失败 → ' + failures.join('；');
        return this;
    }

    /** 降级模式：没有 document-start 保证，只能等 dom-ready。仅用于排障。 */
    async _installDegraded(parts) {
        const run = () => {
            const combined = parts.map(p => `/* ${p.name} */\n${p.source}`).join('\n');
            this.wc.executeJavaScript(combined, true).catch(() => { });
        };
        this.wc.on('dom-ready', run);
        this._degradedHandler = run;
        if (!this.wc.isLoading()) run();
    }

    async uninstall() {
        if (this._degradedHandler) {
            this.wc.removeListener('dom-ready', this._degradedHandler);
            this._degradedHandler = null;
        }
        if (this.attached && !this.wc.isDestroyed() && this.dbg.isAttached()) {
            for (const id of this.scripts) {
                try {
                    await this._command('Page.removeScriptToEvaluateOnNewDocument', { identifier: id }, 3000);
                } catch (_) { /* 卸载尽力而为 */ }
            }
            try { this.dbg.detach(); } catch (_) { }
        }
        this.scripts = [];
        this.attached = false;
    }

    status() {
        return {
            degraded: this.degraded,
            attached: this.attached,
            scriptCount: this.scripts.length,
            error: this.error
        };
    }
}

module.exports = { Injector, buildGuard, wrapGuard, withTimeout, CDP_TIMEOUT };
