/**
 * shell 页逻辑。只做三件事：
 *   1. 把内容区矩形报给主进程（账号视图按它定位）
 *   2. 渲染侧边栏标签与看板的账号列表
 *   3. 接驱动的 status 事件，更新标签状态点
 *
 * 这里刻意不保存业务真相 —— 账号、开关、指标的主副本都在主进程。
 * shell 只是投影，重载后能完全恢复。
 */
'use strict';

const api = window.consoleAPI;

const el = {
    tabs: document.getElementById('tabs'),
    stage: document.getElementById('stage'),
    accountList: document.getElementById('account-list'),
    viewTitle: document.getElementById('view-title'),
    pillMode: document.getElementById('pill-mode'),
    pluginSummary: document.getElementById('plugin-summary'),
    layoutSummary: document.getElementById('layout-summary'),
    mToday: document.getElementById('m-today'),
    mDone: document.getElementById('m-done'),
    mActive: document.getElementById('m-active'),
    mAlerts: document.getElementById('m-alerts')
};

let accounts = [];
let activeView = 'dashboard';           // 'dashboard' | accountId
const accountState = new Map();         // accountId -> { state, playing, detail }

/* ---------------- 内容区矩形上报 ---------------- */

let lastReported = '';

function reportStageRect() {
    const r = el.stage.getBoundingClientRect();
    const rect = { x: r.left, y: r.top, width: r.width, height: r.height };
    // 只有真的变了才发，避免 resize 风暴里每帧一条 IPC
    const key = `${Math.round(rect.x)}:${Math.round(rect.y)}:${Math.round(rect.width)}:${Math.round(rect.height)}`;
    if (key === lastReported) return;
    lastReported = key;
    api.reportContentRect(rect);
}

// ResizeObserver 覆盖窗口缩放、侧边栏变化、滚动条出现等一切会让内容区变形的因素
const ro = new ResizeObserver(() => reportStageRect());
ro.observe(el.stage);
window.addEventListener('resize', reportStageRect);
window.addEventListener('load', reportStageRect);

/* 首帧必须**同步**上报，不能只靠 rAF：
 * 窗口被隐藏或完全遮挡时浏览器不产帧，rAF 永不回调（实测隐藏窗口下确实不回调），
 * 账号视图就会一直停在 0×0，用户只会看到一片空白且不知道为什么。
 * getBoundingClientRect 是按需强制布局的，不依赖绘制，所以可以同步拿到正确值。 */
reportStageRect();
requestAnimationFrame(reportStageRect);      // 有帧时再校正一次，兜住字体加载带来的偏移

/* ---------------- 视图切换 ---------------- */

function setActiveView(id) {
    activeView = id;
    for (const btn of el.tabs.querySelectorAll('.tab')) {
        btn.classList.toggle('tab-active', btn.dataset.view === id);
    }
    if (id === 'dashboard') {
        el.viewTitle.textContent = '看板';
        el.pillMode.textContent = '看板模式';
        api.showDashboard();
    } else {
        const acc = accounts.find(a => a.id === id);
        el.viewTitle.textContent = acc ? acc.name : id;
        el.pillMode.textContent = '网页模式';
        api.selectAccount(id);
        // 视图被原生层盖住，内容区尺寸不变，但仍重报一次以防刚切换时布局未定
        requestAnimationFrame(reportStageRect);
    }
}

/* ---------------- 渲染 ---------------- */

function stateOf(id) {
    return accountState.get(id) || {};
}

function renderTabs() {
    const frag = document.createDocumentFragment();

    const dash = document.createElement('button');
    dash.type = 'button';
    dash.className = 'tab' + (activeView === 'dashboard' ? ' tab-active' : '');
    dash.dataset.view = 'dashboard';
    dash.innerHTML = '<span class="tab-dot"></span><span class="tab-label">看板</span>';
    dash.addEventListener('click', () => setActiveView('dashboard'));
    frag.appendChild(dash);

    for (const acc of accounts) {
        const st = stateOf(acc.id);
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'tab' + (activeView === acc.id ? ' tab-active' : '');
        btn.dataset.view = acc.id;
        const state = st.viewState || (acc.needsConfig ? 'config' : '');
        if (state) btn.dataset.state = state;
        btn.title = acc.name + (st.detail ? ' — ' + st.detail : '');

        const dot = document.createElement('span');
        dot.className = 'tab-dot';
        const label = document.createElement('span');
        label.className = 'tab-label';
        label.textContent = acc.name;
        btn.append(dot, label);
        btn.addEventListener('click', () => setActiveView(acc.id));
        frag.appendChild(btn);
    }

    el.tabs.replaceChildren(frag);
}

function renderAccounts() {
    if (!accounts.length) {
        el.accountList.innerHTML = '<p class="empty">还没有账号。配置文件位于用户数据目录下的 accounts.json。</p>';
        return;
    }
    const frag = document.createDocumentFragment();
    for (const acc of accounts) {
        const st = stateOf(acc.id);
        const row = document.createElement('div');
        row.className = 'account-row';
        row.addEventListener('click', () => setActiveView(acc.id));

        const left = document.createElement('div');
        const name = document.createElement('div');
        name.className = 'account-name';
        name.textContent = acc.name;

        if (acc.needsConfig) {
            const tag = document.createElement('span');
            tag.className = 'tag tag-warn';
            tag.textContent = '待填入口地址';
            name.appendChild(tag);
        }
        if (acc.injectError) {
            const tag = document.createElement('span');
            tag.className = 'tag tag-bad';
            tag.textContent = '注入失败';
            name.appendChild(tag);
        }

        const sub = document.createElement('div');
        sub.className = 'account-sub';
        sub.textContent = [acc.pluginName || acc.pluginId, st.detail || acc.startUrl || '—']
            .filter(Boolean).join(' · ');

        left.append(name, sub);

        const side = document.createElement('div');
        side.className = 'account-side';
        side.textContent = st.progressText || '—';

        row.append(left, side);
        frag.appendChild(row);
    }
    el.accountList.replaceChildren(frag);
}

function renderMetrics() {
    const all = [...accountState.values()];
    const playing = all.filter(s => s.playing).length;
    const alerts = all.filter(s => s.viewState === 'alert').length;
    el.mActive.textContent = String(playing);
    el.mAlerts.textContent = String(alerts);
    // 今日学时 / 完成章节依赖 metrics-store，尚未接入 —— 保持 "—" 而不是填 0
}

function renderAll() {
    renderTabs();
    renderAccounts();
    renderMetrics();
}

/* ---------------- 事件 ---------------- */

api.onAccounts(payload => {
    const list = (payload && payload.accounts) || [];
    accounts = list;
    if (activeView !== 'dashboard' && !accounts.some(a => a.id === activeView)) {
        activeView = 'dashboard';
    }
    renderAll();

    const plugins = (payload && payload.plugins) || [];
    el.pluginSummary.textContent = plugins.length
        ? `${plugins.length} 个插件 · ${plugins.map(p => p.name).join(' / ')}`
        : '无可用插件';
});

api.onLayout(layout => {
    if (!layout) return;
    const v = layout.view;
    el.layoutSummary.textContent = v
        ? `视图 ${v.width}×${v.height} @${v.x},${v.y}`
        : `视图未显示（${layout.reason || '—'}）`;
});

api.onEvent(evt => {
    if (!evt || !evt.accountId) return;
    const st = accountState.get(evt.accountId) || {};
    const p = evt.payload || {};

    if (p.type === 'status') {
        st.playing = !!p.playing;
        st.viewState = st.playing ? 'playing' : (st.viewState === 'alert' ? 'alert' : '');
        st.detail = st.playing ? '播放中' : '空闲';
    } else if (p.type === 'lesson') {
        const l = p.lesson || {};
        st.detail = l.title || (l.id ? '章节 ' + l.id : st.detail);
    } else if (p.type === 'progress') {
        st.progressText = p.percent == null ? '—' : p.percent + '%';
    } else if (p.type === 'captcha') {
        st.detail = '验证码处理中';
    } else if (p.type === 'error') {
        st.viewState = 'alert';
        st.detail = p.message || '需要人工处理';
    } else if (p.type === 'log') {
        return;                      // 日志不进 UI，避免噪音
    }

    accountState.set(evt.accountId, st);
    renderTabs();
    renderAccounts();
    renderMetrics();
});

/* ---------------- 启动 ---------------- */

(async function boot() {
    try {
        const payload = await api.getAccounts();
        accounts = (payload && payload.accounts) || [];
        const plugins = (payload && payload.plugins) || [];
        el.pluginSummary.textContent = plugins.length
            ? `${plugins.length} 个插件 · ${plugins.map(p => p.name).join(' / ')}`
            : '无可用插件';
    } catch (e) {
        el.pluginSummary.textContent = '加载账号失败：' + e.message;
    }
    renderAll();
    setActiveView('dashboard');
    reportStageRect();          // 渲染完再报一次，确保侧边栏宽度已生效
})();
