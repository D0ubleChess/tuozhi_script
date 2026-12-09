/**
 * 窗口与视图布局。
 *
 * 结构：一个 BaseWindow，里面平铺两个层级的东西 ——
 *   shell view   ：铺满窗口，负责侧边栏 / 标签栏 / 看板
 *   账号 view ×N ：由 shell 上报的内容区矩形定位，原生叠加在 shell 之上
 *
 * 账号 view 的位置**不在主进程里写死**：shell 用 getBoundingClientRect() 实测后经 IPC 上报，
 * 主进程只做取整与夹紧（见 layout.js）。布局常量只有 CSS 一处，改样式不会与主进程脱节。
 */
'use strict';

const path = require('node:path');
const { BaseWindow, WebContentsView, screen } = require('electron');
const { computeShellBounds, computeViewBounds, isValidContentRect } = require('./layout.js');

const SHELL_DIR = path.join(__dirname, '..', 'shell');
const PRELOAD_DIR = path.join(__dirname, '..', 'preload');

class WindowManager {
    constructor() {
        this.win = null;
        this.shellView = null;
        this.views = new Map();          // accountId -> WebContentsView
        this.activeId = null;
        this.contentRect = { x: 0, y: 0, width: 0, height: 0 };
        this.lastLayout = null;
        this._onDisplayChange = null;
    }

    create({ width = 1360, height = 860, show = true } = {}) {
        this.win = new BaseWindow({ width, height, minWidth: 900, minHeight: 600, show: false });

        this.shellView = new WebContentsView({
            webPreferences: {
                preload: path.join(PRELOAD_DIR, 'shell.js'),
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true
            }
        });
        this.win.contentView.addChildView(this.shellView);
        this.shellView.webContents.loadFile(path.join(SHELL_DIR, 'index.html'));

        this.win.on('resize', () => this.relayout('resize'));
        this.win.on('maximize', () => this.relayout('maximize'));
        this.win.on('unmaximize', () => this.relayout('unmaximize'));
        this.win.on('enter-full-screen', () => this.relayout('fullscreen'));
        this.win.on('leave-full-screen', () => this.relayout('fullscreen'));

        // 跨显示器拖动或系统缩放变化都会改 DIP 尺寸，必须跟着重排。
        // screen 的监听是全局的，窗口销毁时要摘掉，否则残留闭包会摸到已销毁的 view。
        this._onDisplayChange = () => this.relayout('display-metrics');
        screen.on('display-metrics-changed', this._onDisplayChange);
        screen.on('display-added', this._onDisplayChange);
        screen.on('display-removed', this._onDisplayChange);

        this.win.once('ready-to-show', () => { if (show) this.win.show(); });
        this.win.on('closed', () => this.destroy());
        return this.win;
    }

    getContentSize() {
        if (!this.win || this.win.isDestroyed()) return { width: 0, height: 0 };
        const [width, height] = this.win.getContentSize();
        return { width, height };
    }

    /** shell 上报内容区矩形（CSS px == DIP，不要再乘 devicePixelRatio）。 */
    setContentRect(rect, source = 'shell') {
        if (!isValidContentRect(rect)) {
            return this.relayout(source + ':rejected');
        }
        this.contentRect = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
        return this.relayout(source);
    }

    addAccount(account) {
        if (!account || !account.id) throw new Error('账号缺少 id');
        if (this.views.has(account.id)) return this.views.get(account.id);

        const view = new WebContentsView({
            webPreferences: {
                // 每账号独立分区：Cookie / localStorage / IndexedDB 全隔离，同平台多账号互不顶号
                partition: account.partition || `persist:acct-${account.id}`,
                preload: path.join(PRELOAD_DIR, 'account.js'),
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
                // 看板模式会隐藏账号视图；默认节流会压低 requestAnimationFrame/定时器，
                // 站点的 30s 心跳和播放状态都会受影响，所以账号视图必须关闭后台节流。
                backgroundThrottling: false
            }
        });
        this.views.set(account.id, view);
        this.win.contentView.addChildView(view);
        this._setVisible(view, false);      // 先隐藏，选中时才显示
        return view;
    }

    removeAccount(id) {
        const view = this.views.get(id);
        if (!view) return;
        this.views.delete(id);
        if (this.activeId === id) this.activeId = null;
        try { this.win.contentView.removeChildView(view); } catch (_) { }
        try { view.webContents.close(); } catch (_) { }
    }

    selectAccount(id) {
        this.activeId = id;
        for (const [vid, view] of this.views) this._setVisible(view, vid === id);
        return this.relayout('select');
    }

    /** 看板模式：所有账号视图隐藏，shell 的内容区露出来。 */
    showDashboard() {
        this.activeId = null;
        for (const view of this.views.values()) this._setVisible(view, false);
        return this.relayout('dashboard');
    }

    _setVisible(view, visible) {
        if (!view) return;
        if (typeof view.setVisible === 'function') { view.setVisible(visible); return; }
        // 兜底：本仓库锁定 Electron ^45，setVisible 存在；这里只为不把版本假设写死成崩溃
        if (!visible) view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    }

    relayout(source = 'manual') {
        if (!this.win || this.win.isDestroyed()) return null;
        const size = this.getContentSize();

        const shell = computeShellBounds(size);
        this.shellView.setBounds(shell.bounds);

        const active = this.activeId ? this.views.get(this.activeId) : null;
        let viewResult = null;
        if (active) {
            viewResult = computeViewBounds(this.contentRect, size);
            if (viewResult.visible) {
                active.setBounds(viewResult.bounds);
                this._setVisible(active, true);
            } else {
                // 内容区退化（例如窗口被拖得极窄）时宁可藏起来，也不塞一个 0 尺寸视图
                this._setVisible(active, false);
            }
        }

        this.lastLayout = {
            source,
            window: size,
            shell: shell.bounds,
            contentRect: this.contentRect,
            view: viewResult ? viewResult.bounds : null,
            visible: viewResult ? viewResult.visible : false,
            reason: viewResult ? viewResult.reason : 'no-active-account'
        };
        return this.lastLayout;
    }

    /** 供 --debug-plugin 与排障使用：把当前布局与 DIP 事实一次性摊开。 */
    debugLayout() {
        const display = screen.getPrimaryDisplay();
        return {
            layout: this.lastLayout,
            contentSize: this.getContentSize(),
            bounds: this.win && !this.win.isDestroyed() ? this.win.getBounds() : null,
            display: {
                bounds: display.bounds, workArea: display.workArea, scaleFactor: display.scaleFactor
            },
            accounts: [...this.views.keys()],
            activeId: this.activeId
        };
    }

    destroy() {
        if (this._onDisplayChange) {
            screen.removeListener('display-metrics-changed', this._onDisplayChange);
            screen.removeListener('display-added', this._onDisplayChange);
            screen.removeListener('display-removed', this._onDisplayChange);
            this._onDisplayChange = null;
        }
        this.views.clear();
        this.shellView = null;
        this.win = null;
    }
}

module.exports = { WindowManager };
