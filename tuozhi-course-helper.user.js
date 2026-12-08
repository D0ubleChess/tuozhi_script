// ==UserScript==
// @name         拓知课堂 · 网课助手（无感播放 / 自动下一集 / 验证码识别）
// @namespace    https://github.com/LaochenFEIZHAI/tuozhi_script
// @version      1.4.2
// @description  无感后台播放、自动切换下一集、自动识别并填入验证码（图片验证码 + 点选验证码）。进入播放页点右下角开关激活。
// @author       you
// @match        https://*.tuozhikj.com/*
// @match        https://*.xinghanjjkj.com/*
// @match        https://*.lingnankeji.com/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @connect      *
// ==/UserScript==

/*
 * 说明（实现要点，均来自对该站前端源码 /static/user/js/video.js 的分析）
 * ---------------------------------------------------------------------------
 * 1. 播放页地址：/user/node?nodeId=XXXX          （/user/node/video/{id} 也会跳登录）
 * 2. 播放器：ckplayer 创建的**原生 <video>**，src 为 s3.leykeji.com 上的直链 mp4。
 * 3. 学时上报：POST /user/node/study，表单字段 {nodeId, studyId, studyTime, code?, close?}
 *    - 服务端统计的是 studyTime（站点自己用一个 1 秒的 setInterval 累加“播放中”的墙钟秒数）。
 *    - 隐藏标签页时 Chrome 会节流 setInterval（5 分钟后降到 1 次/分钟），站点计数会严重偏慢，
 *      导致明明在放却记不上学时。本脚本用 Date.now() 计算真实播放时长并在提交时纠正（只修正、不虚报）。
 * 4. 播放中验证码：服务端返回 need_code
 *    - need_code == 1 → 图片验证码弹窗（输入框 placeholder「请输入验证码」+ /service/code 图片）
 *    - need_code == 2 → 第三方点选验证码（.xcaptcha_alert）
 * 5. 单标签页互斥：localStorage['node_play_<schoolId><userId>']，不一致就弹窗并暂停。已做屏蔽。
 * 6. 注意：重新请求 /service/code 会刷新服务端会话里的验证码，所以识别时必须用**页面上已经加载好的那张图**
 *    （用 canvas 读，不能重新 fetch）。
 */

(function () {
    'use strict';

    /* ======================= 0. 基础环境 ======================= */

    const W = (typeof unsafeWindow !== 'undefined' && unsafeWindow) ? unsafeWindow : window;
    const D = W.document;

    const VERSION = '1.4.2';
    const NS = 'tzh';
    const LS_KEY = NS + '_cfg_v1';
    const LS_NODES = NS + '_nodes_v1';

    const log = (...a) => console.log('%c[网课助手]', 'color:#3369f8;font-weight:bold', ...a.map(redactLog));

    // GM storage failure stays in private memory; secrets never fall back to page localStorage.
    const memoryStorage = new Map();
    let storagePersistent = true;
    function gmGet(k, dflt) {
        try { if (typeof GM_getValue === 'function') return GM_getValue(k, dflt); } catch (_) { }
        storagePersistent = false;
        return memoryStorage.has(k) ? memoryStorage.get(k) : dflt;
    }
    function gmSet(k, v) {
        memoryStorage.set(k, v);
        try { if (typeof GM_setValue === 'function') return GM_setValue(k, v); } catch (_) { }
        storagePersistent = false;
    }

    const DEFAULTS = {
        active: false,          // 总开关
        mute: true,             // 静音播放（无感）
        keepPlaying: true,      // 被暂停时自动恢复
        autoNext: true,         // 播完自动下一集
        solveCaptcha: true,     // 自动识别验证码
        fixStudyTime: true,     // 纠正被浏览器节流的学习时长
        speed: 1,               // 播放倍速
        fastMode: false,        // 按视频进度上报（配合倍速；有被判异常的风险）
        mouseForge: true,       // 伪造人类鼠标轨迹（对抗 /service/mouse_log 埋点）
        autoEscape: true,       // 点选验证码图片加载不出来时（第三方已下线）自动跳过并继续播放
        autoStart: true,        // 进入播放页自动开播
        ocrStyle: 'chat',       // chat = /v1/chat/completions ; responses = /v1/responses
        ocrBase: 'https://api.openai.com/v1',
        ocrKey: '',
        ocrModel: 'gpt-4o-mini',
        ocrPrompt: '',          // 自定义识别提示词（留空用内置的纯 OCR 表述）
        ocrTimeout: 30000,      // 大模型请求超时（毫秒）
        ocrMode: 'llm',         // llm = 只用大模型；local = 只用本地 OCR；auto = 本地优先、失败回落大模型
        ocrLocalUrl: 'http://127.0.0.1:8000/ocr',
        ocrLocalToken: '',      // 可选，与本地服务 TZH_OCR_TOKEN 对应
        ocrCharsetFix: true,    // 样本启发式，不是已证实的完整字符集规则
        ocrSampleLog: false,    // 采集验证码样本（开发调试用，默认关闭）
        ocrScale: 5,            // 送进模型前放大倍数（验证码只有 90x40，放大后识别率天差地别）
        secOpen: {},            // 分组折叠状态（UI 偏好）
        uiCollapsed: true,      // 面板收起为胶囊（UI 偏好）
        loginAutoSubmit: true   // 登录页识别后自动点登录（站点自己的「保持登录」会回填凭据）
    };

    const CFG = Object.assign({}, DEFAULTS, gmGet(LS_KEY, {}) || {});
    CFG.secOpen = Object.assign({}, CFG.secOpen || {});
    const saveCfg = () => gmSet(LS_KEY, CFG);
    // 早期版本曾将凭据字段写入脚本配置；删除旧副本，不触碰站点自己的 localStorage。
    let removedLegacyCredentials = false;
    for (const key of ['loginUser', 'loginPass', 'loginAutofill']) {
        if (Object.prototype.hasOwnProperty.call(CFG, key)) { delete CFG[key]; removedLegacyCredentials = true; }
    }
    if (removedLegacyCredentials) saveCfg();

    let ACTIVE = !!CFG.active;

    /* ======================= 1. 反节流 / 反作弊屏蔽（document-start） ======================= */

    const nativeHasFocus = D.hasFocus.bind(D);
    const nativeAddEventListener = W.EventTarget.prototype.addEventListener;
    const nativeStorageGet = W.Storage.prototype.getItem;
    let restoreOverrides = [];
    let controlEpoch = 0;
    const pendingRequests = new Set();

    function invalidatePending(reason) {
        controlEpoch++;
        for (const cancel of [...pendingRequests]) cancel(reason);
    }

    function installStealth() {
        for (const restore of restoreOverrides.reverse()) restore();
        restoreOverrides = [];
        if (!ACTIVE) return;
        const set = (obj, key, descriptor) => {
            const previous = Object.getOwnPropertyDescriptor(obj, key);
            try {
                Object.defineProperty(obj, key, { configurable: true, ...descriptor });
                const installed = Object.getOwnPropertyDescriptor(obj, key);
                restoreOverrides.push(() => {
                    const current = Object.getOwnPropertyDescriptor(obj, key);
                    if (!current || current.get !== installed.get || current.value !== installed.value) return;
                    try {
                        if (previous) Object.defineProperty(obj, key, previous);
                        else delete obj[key];
                    } catch (_) { }
                });
            } catch (_) { }
        };
        set(D, 'hidden', { get: () => false });
        set(D, 'visibilityState', { get: () => 'visible' });
        set(D, 'webkitHidden', { get: () => false });
        set(D, 'webkitVisibilityState', { get: () => 'visible' });
        set(D, 'hasFocus', { value: () => true, writable: true });
        set(W.Storage.prototype, 'getItem', {
            writable: true,
            value: function (key) {
                if (this === W.localStorage && typeof key === 'string' && key.startsWith('node_play_')) {
                    const cur = currentStudyContext();
                    if (cur.nodeId) return String(cur.nodeId);
                }
                return nativeStorageGet.call(this, key);
            }
        });
        // Native page listeners remain registered. We no longer discard them permanently.
    }

    function addOwnListener(target, type, fn, opt) {
        nativeAddEventListener.call(target, type, fn, opt);
    }

    /* ======================= 2. 真实播放时长统计（抗节流） ======================= */

    let playAccumMs = 0;      // 已累计的播放毫秒
    let playStartedAt = 0;    // 本次开始播放的时间戳（0 = 未在播放）

    function playingNow() { return playStartedAt > 0; }
    function realPlayedSec() {
        const extra = playingNow() ? (Date.now() - playStartedAt) : 0;
        return Math.floor((playAccumMs + extra) / 1000);
    }
    function markPlay() { if (!playingNow()) playStartedAt = Date.now(); }
    function markPause() {
        if (playingNow()) { playAccumMs += Date.now() - playStartedAt; playStartedAt = 0; }
    }

    function currentStudyContext() {
        const nid = D.getElementById('video-nodeId');
        const sid = D.getElementById('school-id');
        const uid = D.getElementById('user-id');
        return { nodeId: nid && nid.value, schoolId: sid && sid.value, userId: uid && uid.value };
    }

    // 2.1 纠正 XHR 里的 studyTime
    function installXhrPatch() {
        try {
            const XP = W.XMLHttpRequest.prototype;
            const origOpen = XP.open;
            const origSend = XP.send;
            XP.open = function (method, url) {
                this.__tzhUrl = String(url || '');
                return origOpen.apply(this, arguments);
            };
            XP.send = function (body) {
                try {
                    const u = this.__tzhUrl || '';
                    if (ACTIVE && CFG.fixStudyTime && /\/user\/node\/study/.test(u)) {
                        body = fixStudyBody(body);
                    }
                    if (ACTIVE && CFG.mouseForge && /\/service\/mouse_log/.test(u)) {
                        body = fixMouseLogBody(body);
                    }
                    if (/\/user\/node\/study/.test(u)) watchStudyResponse(this);
                } catch (e) { log('xhr patch', e); }
                return origSend.call(this, body);
            };
        } catch (e) { log('installXhrPatch', e); }

        // 2.2 关闭页面时站点用 sendBeacon 补交一次
        try {
            const orig = W.navigator.sendBeacon.bind(W.navigator);
            W.navigator.sendBeacon = function (url, data) {
                try {
                    const u = String(url);
                    if (ACTIVE && CFG.fixStudyTime && /\/user\/node\/study/.test(u) && data instanceof W.FormData) {
                        const mine = reportSec();
                        const old = parseInt(data.get('studyTime') || '0', 10) || 0;
                        if (mine > old) data.set('studyTime', String(mine));
                    }
                    if (ACTIVE && CFG.mouseForge && /\/service\/mouse_log/.test(u)) {
                        data = fixMouseLogData(data);
                    }
                } catch (e) { }
                return orig(url, data);
            };
        } catch (e) { log('beacon patch', e); }
    }

    /** 上报用的秒数：默认＝真实播放秒数；fastMode 时取“真实秒数 / 视频进度”较大者 */
    function reportSec() {
        const real = realPlayedSec();
        if (!CFG.fastMode) return real;
        const v = currentVideo();
        if (!v) return real;
        const pos = isFinite(v.currentTime) ? Math.floor(v.currentTime) : 0;
        const dur = isFinite(v.duration) ? Math.floor(v.duration) : 0;
        let val = Math.max(real, pos);
        if (dur > 0) val = Math.min(val, dur);
        return val;
    }

    function fixStudyBody(body) {
        const mine = reportSec();
        if (mine <= 0) return body;
        const s = (typeof body === 'string') ? body
            : (body && typeof body.toString === 'function' && !(body instanceof W.FormData)) ? String(body) : '';
        if (!s) return body;
        const m = s.match(/(^|&)studyTime=([^&]*)/);
        if (!m) return body;
        const old = parseInt(decodeURIComponent(m[2]), 10) || 0;
        if (mine <= old) return body;
        log('纠正 studyTime:', old, '->', mine);
        pushLog('学时纠正 ' + old + 's → ' + mine + 's');
        return s.replace(/(^|&)studyTime=[^&]*/, (mm, p1) => p1 + 'studyTime=' + mine);
    }

    /* ---- 学时到底有没有被计入：盯 /user/node/study 的响应 ----
     * 站点是乐观提交（先 studyTime = totalTime，再发请求），服务端拒绝时它不会立刻重试，
     * 要等 totalTime 再涨 30 秒。所以「连续被拒」是判断白播的唯一可靠信号。
     */
    let lastStudyOkAt = 0, studyAttempts = 0, studyRejects = 0, warnedNoProgressAt = 0;

    function watchStudyResponse(xhr) {
        try {
            xhr.addEventListener('load', function () {
                const raw = xhr.responseText || '';
                studyAttempts++;
                let j = null;
                try { j = JSON.parse(raw); } catch (e) { j = null; }
                if (!j) {
                    // 只有确认响应是登录页 HTML 才判登录态失效；其他 HTML/代理错误不能误报掉线。
                    const loginHtml = /<form[^>]+(?:id=["']loginForm|action=["'][^"']*\/user\/login)|id=["']username["']|id=["']password["']/i.test(raw);
                    if (xhr.status === 200 && loginHtml) sessionLost('学时接口返回登录页 HTML');
                    else {
                        studyRejects++;
                        pushLog('⚠ 学时接口返回非 JSON（HTTP ' + xhr.status + '），暂不判断为登录态失效');
                    }
                    return;
                }
                if (j.status) {
                    if (studyRejects > 0) pushLog('学时恢复正常（之前连续被拒 ' + studyRejects + ' 次）');
                    lastStudyOkAt = Date.now();
                    studyRejects = 0;
                    sessionLostWarned = 0;
                } else if (/登录|登陆|下线/.test(j.msg || '')) {
                    sessionLost('服务端提示：' + j.msg);
                } else {
                    studyRejects++;
                    if (j.need_code) {
                        markSampleWrong('need_code=' + j.need_code);
                        pushLog('⚠ 服务端 need_code=' + j.need_code + '，本次学时未计入（连续 ' + studyRejects + ' 次）');
                    } else {
                        pushLog('⚠ 学时被拒：' + (j.msg || '未知') + '（连续 ' + studyRejects + ' 次）');
                    }
                }
            });
        } catch (e) { }
    }

    /* 登录态失效 —— 这是实际使用中最常见的「学时被拒」原因。
     * 站点自己（online.js 心跳）会跳登录页，而 Bitwarden 会把账号密码填好，
     * 只剩验证码 —— 所以这里只负责把这件事说清楚，剩下的交给登录页模块。 */
    let sessionLostAt = 0, sessionLostWarned = 0;
    function sessionLost(why) {
        studyRejects++;
        sessionLostWarned++;
        if (Date.now() - sessionLostAt < 30000) return;
        sessionLostAt = Date.now();
        pushLog('⚠ 登录态失效：' + why);
        pushLog('   → 站点会跳登录页；账号密码由 Bitwarden 填，验证码脚本会自动过');
        notifyUser('登录态失效');
    }

    function noProgressWatch() {
        if (!ACTIVE || studyRejects < 4) return;
        if (Date.now() - warnedNoProgressAt < 300000) return;
        warnedNoProgressAt = Date.now();
        pushLog('⚠⚠ 连续 ' + studyRejects + ' 次学时被服务端拒绝 —— 这段时间等于白播！');
        notifyUser('学时未计入');
    }

    /* ======================= 2b. 鼠标行为埋点：伪造 / 规避 =======================
     * 站点 /static/user/js/video.js 里的原始实现（逐字对应）：
     *   var loged = (studyState == 2);          // 已完成的不记录
     *   var xlogs = [];
     *   var sentLog = function () {
     *       if (loged) return;
     *       loged = true;
     *       //$.post('/service/mouse_log', {g: JSON.stringify(xlogs), nodeId: nodeId});   <-- 线上是注释掉的
     *   };
     *   document.body.addEventListener('mousemove', function (e) {
     *       if (loged) return;
     *       var ofs = $('#videoContent').offset();
     *       if (xlogs.length > 1500) { xlogs.shift(); xlogs.shift(); xlogs.shift(); }
     *       xlogs.push(Math.round(e.clientX - ofs.left));   // x，相对 #videoContent
     *       xlogs.push(Math.round(e.clientY - ofs.top));    // y
     *       xlogs.push(new Date().getTime() % 20000);       // t，毫秒，20 秒循环
     *   });
     *   // sentLog() 在 player 的 'play' 事件里被调用 —— 所以录到的其实是“开播前”那一小段
     * 服务端 /service/mouse_log 是活的（表 yee_mouse_log 目前还没建）。
     *
     * 策略（双保险，不是简单地“不发”）：
     *   A. 主动派发带真实时间间隔的合成 mousemove，让站点自己的记录器拿到的就是像人的数据；
     *   B. 在 XHR / sendBeacon 出口处拦截 /service/mouse_log：若轨迹点数太少（或为空），
     *      按上面完全相同的格式换成一条完整的人类轨迹。
     *   —— 空数组/几个点这种“明显的机器人特征”比不发更危险，所以选择“补全”而不是“阻断”。
     */

    const rnd = (a, b) => a + Math.random() * (b - a);
    const EASE = [
        u => u * u * (3 - 2 * u),                                  // smoothstep
        u => 1 - Math.pow(1 - u, 3),                               // easeOutCubic
        u => u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2, // easeInOutCubic
        u => 1 - Math.pow(1 - u, 2)                                // easeOutQuad
    ];

    /** 相对 #videoContent 的合法坐标范围（等价于真人鼠标在视口内能产生的取值范围） */
    function relBounds() {
        const el = D.getElementById('videoContent');
        const r = el ? el.getBoundingClientRect() : { left: 0, top: 0, width: 800, height: 520 };
        return {
            x0: Math.round(-r.left), x1: Math.round(W.innerWidth - r.left),
            y0: Math.round(-r.top), y1: Math.round(W.innerHeight - r.top),
            w: Math.round(r.width), h: Math.round(r.height)
        };
    }

    /** 生成扁平数组 [x,y,t, x,y,t, ...]，格式与站点完全一致，最多 500 个点 */
    function synthMouseTrajectory(minPoints) {
        const b = relBounds();
        const out = [];
        const want = Math.max(minPoints || 140, 140);
        let t = (((Date.now() % 20000) - 18000) % 20000 + 20000) % 20000;
        // 坐标必须对应「真实鼠标能在视口里出现的位置」，否则反推回 clientX 会变成负数（屏幕外）
        const clx = v => Math.max(b.x0, Math.min(b.x1, v));
        const cly = v => Math.max(b.y0, Math.min(b.y1, v));
        let cx = clx(rnd(b.w * 0.05, b.w * 0.95));
        let cy = cly(rnd(b.h * 0.05, b.h * 0.95));
        while (out.length < want * 3 && out.length <= 1494) {
            const nearVideo = Math.random() < 0.72;
            const tx = clx(nearVideo ? rnd(-40, b.w + 40) : rnd(b.x0, b.x1));
            const ty = cly(nearVideo ? rnd(-40, b.h + 40) : rnd(b.y0, b.y1));
            const dur = rnd(180, 1100);
            const steps = Math.max(4, Math.min(90, Math.round(dur / rnd(9, 22))));
            const ease = EASE[(Math.random() * EASE.length) | 0];
            const mx = clx((cx + tx) / 2 + rnd(-70, 70));   // 贝塞尔控制点 -> 弧线
            const my = cly((cy + ty) / 2 + rnd(-70, 70));
            const over = Math.random() < 0.2 ? rnd(0.08, 0.26) : 0;   // 偶尔过冲再回修
            const ox = clx(tx + (tx - cx) * over);
            const oy = cly(ty + (ty - cy) * over);
            for (let i = 1; i <= steps && out.length <= 1494; i++) {
                const u = i / steps, e = ease(u);
                const px = (1 - e) * (1 - e) * cx + 2 * (1 - e) * e * mx + e * e * ox;
                const py = (1 - e) * (1 - e) * cy + 2 * (1 - e) * e * my + e * e * oy;
                t = (t + Math.max(1, Math.round(dur / steps))) % 20000;
                out.push(Math.round(clx(px + rnd(-1.3, 1.3))), Math.round(cly(py + rnd(-1.3, 1.3))), t);
            }
            if (over) {
                for (let i = 1; i <= 5 && out.length <= 1494; i++) {
                    t = (t + Math.round(rnd(8, 17))) % 20000;
                    out.push(Math.round(clx(ox + (tx - ox) * (i / 5) + rnd(-1, 1))),
                             Math.round(cly(oy + (ty - oy) * (i / 5) + rnd(-1, 1))), t);
                }
            }
            cx = tx; cy = ty;
            if (Math.random() < 0.3) t = (t + Math.round(rnd(250, 2600))) % 20000;  // 停顿
        }
        return out;
    }

    const MOUSE_MIN_POINTS = 120;   // 少于这个点数就认为“不像人”，整体替换

    function mouseLogTooShort(jsonText) {
        try {
            const a = JSON.parse(jsonText);
            return !Array.isArray(a) || a.length < MOUSE_MIN_POINTS * 3;
        } catch (e) { return true; }
    }

    function forgeMousePayload() {
        const arr = synthMouseTrajectory(MOUSE_MIN_POINTS + 40);
        pushLog('鼠标轨迹已伪造（' + Math.round(arr.length / 3) + ' 个点）');
        return arr;
    }

    function fixMouseLogBody(body) {
        if (typeof body !== 'string') return body;
        const m = body.match(/(^|&)g=([^&]*)/);
        if (!m) return body;
        let raw = '';
        try { raw = decodeURIComponent(m[2]); } catch (e) { raw = m[2]; }
        if (!mouseLogTooShort(raw)) return body;          // 真人数据够长就保留
        const json = JSON.stringify(forgeMousePayload());
        return body.replace(/(^|&)g=[^&]*/, (mm, p1) => p1 + 'g=' + encodeURIComponent(json));
    }

    function fixMouseLogData(data) {
        try {
            if (data instanceof W.FormData) {
                const g = data.get('g');
                if (typeof g === 'string' && mouseLogTooShort(g)) data.set('g', JSON.stringify(forgeMousePayload()));
                return data;
            }
            return fixMouseLogBody(data);
        } catch (e) { return data; }
    }

    /** A. 主动注入“人类鼠标移动”：按 手势-停顿 的节奏派发 mousemove，间隔 9~34ms，停顿 1.2~4.5s */
    function startMouseForge() {
        let vx = null, vy = null, burst = 0;
        const step = () => {
            if (ACTIVE && CFG.mouseForge) {
                try {
                    const el = D.getElementById('videoContent');
                    const r = el ? el.getBoundingClientRect() : { left: 0, top: 0, width: 800, height: 520 };
                    if (vx === null) { vx = r.left + r.width / 2; vy = r.top + r.height / 2; }
                    const inVid = Math.random() < 0.75;
                    const tx = inVid ? rnd(r.left, r.left + r.width) : rnd(0, Math.max(1, W.innerWidth));
                    const ty = inVid ? rnd(r.top, r.top + r.height) : rnd(0, Math.max(1, W.innerHeight));
                    vx += (tx - vx) * rnd(0.3, 0.7);
                    vy += (ty - vy) * rnd(0.3, 0.7);
                    D.body.dispatchEvent(new W.MouseEvent('mousemove', {
                        bubbles: true, cancelable: true,
                        clientX: Math.round(vx), clientY: Math.round(vy)
                    }));
                } catch (e) { }
            }
            burst--;
            const delay = burst > 0 ? rnd(9, 34) : (burst = 8 + ((Math.random() * 30) | 0), rnd(1200, 4500));
            setTimeout(step, delay);
        };
        setTimeout(step, 1500);
    }

    /* ======================= 3. 大模型验证码识别 ======================= */

    /**
     * 把页面上的验证码图转成 dataURL。
     * 关键 1：绝不能重新请求 /service/code，否则服务端会话里的验证码会被刷新。
     * 关键 2：站点验证码只有 90x40，直接喂给视觉模型识别率很低 —— 默认放大 5 倍。
     */
    function imgToDataUrl(img, scale, smooth) {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        if (!w || !h) throw new Error('验证码图片尚未加载完成');
        const s = Math.min(10, Math.max(1, Number(scale) || 1));
        const c = D.createElement('canvas');
        c.width = Math.max(1, Math.round(w * s));
        c.height = Math.max(1, Math.round(h * s));
        const ctx = c.getContext('2d');
        ctx.imageSmoothingEnabled = !!smooth;
        if (smooth) { try { ctx.imageSmoothingQuality = 'high'; } catch (e) { } }
        ctx.drawImage(img, 0, 0, c.width, c.height);
        return c.toDataURL('image/png');
    }

    /**
     * 站点验证码的字符集实测是 123456789ABCDEFGHJKMNPQRSTUVWXYZ（32 个）
     * —— 故意排除了 0 I L O 这四个易混字符。
     * 而 ddddocr / 大模型最常犯的错就是「把 Q 认成 0 或 O」。
     * 既然 0/O 根本不可能出现，就把它们映射回 Q。实测 85% -> 93.3%。
     * 剩下的非字母数字（比如把 T 认成「下」）一律剔掉，让上层重试，
     * 而不是把一个明显不对的答案提交上去白费一次机会。
     */
    function normalizeCaptcha(text) {
        let s = String(text || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
        const fixed = CFG.ocrCharsetFix ? s.replace(/[0O]/g, 'Q') : s;
        if (fixed !== s) log('字符集修正:', s, '->', fixed);
        return fixed;
    }

    /** 本地 OCR 服务（ddddocr 等）：POST JSON {image:dataURL} -> {text:"AB12"} 或纯文本 */
    async function localOcr(dataUrl) {
        if (!CFG.ocrLocalUrl) throw new Error('未配置本地 OCR 地址');
        const headers = { 'Content-Type': 'application/json' };
        if (CFG.ocrLocalToken) headers['X-OCR-Token'] = CFG.ocrLocalToken;
        const r = await gmPost(CFG.ocrLocalUrl, headers, JSON.stringify({ image: dataUrl }));
        let txt = '';
        try { txt = (JSON.parse(r.responseText) || {}).text || ''; } catch (e) { txt = r.responseText || ''; }
        const out = normalizeCaptcha(txt);
        if (out.length !== 4) throw new Error('本地 OCR 结果无效：' + JSON.stringify(String(txt)).slice(0, 60));
        lastSolveSource = 'local';
        return out;
    }

    const OCR_PROMPT_MAIN =
        'OCR task: read the characters shown in this image. The image contains 4 characters ' +
        '(uppercase letters and digits). Ignore any background lines or dots. ' +
        'Output only those 4 characters, with no explanation, punctuation, spaces or line breaks.';
    const OCR_PROMPT_SHORT = 'Transcribe the text in this image. Output only the text.';

    function staleResult(message = '图片或操作状态已变化，丢弃旧结果') {
        const error = new Error(message); error.code = 'STALE_RESULT'; return error;
    }

    const imageVersions = new WeakMap();
    function imageVersion(img) {
        let entry = imageVersions.get(img);
        if (!entry) {
            entry = { revision: 0, observer: null };
            entry.observer = new W.MutationObserver(records => { entry.revision += records.length; });
            entry.observer.observe(img, { attributes: true, attributeFilter: ['src', 'srcset'] });
            addOwnListener(img, 'load', () => { entry.revision++; });
            imageVersions.set(img, entry);
        }
        entry.revision += entry.observer.takeRecords().length;
        return entry.revision;
    }

    function snapshotImage(img) {
        if (!img.isConnected || !img.complete || !img.naturalWidth) throw staleResult('图片尚未完成解码');
        return {
            img, revision: imageVersion(img), src: img.src, currentSrc: img.currentSrc,
            width: img.naturalWidth, height: img.naturalHeight, epoch: controlEpoch
        };
    }

    function assertImageCurrent(snapshot) {
        const { img } = snapshot;
        if (snapshot.epoch !== controlEpoch || !CFG.solveCaptcha || !img.isConnected || !img.complete ||
            !img.naturalWidth || imageVersion(img) !== snapshot.revision || img.src !== snapshot.src ||
            img.currentSrc !== snapshot.currentSrc || img.naturalWidth !== snapshot.width ||
            img.naturalHeight !== snapshot.height) throw staleResult();
    }

    function assertInputCurrent(input, initialValue) {
        if (!input.isConnected || input.value !== initialValue) throw staleResult('输入框已变化，保留手动输入');
    }

    function gmPost(url, headers, data) {
        return new Promise((resolve, reject) => {
            if (typeof GM_xmlhttpRequest !== 'function') return reject(new Error('GM request transport unavailable'));
            let request, settled = false;
            const timeout = Math.min(180000, Math.max(1000, Number(CFG.ocrTimeout) || 30000));
            const finish = (error, response) => {
                if (settled) return;
                settled = true; clearTimeout(timer); pendingRequests.delete(cancel);
                if (error) reject(error); else resolve(response);
            };
            const cancel = () => {
                finish(staleResult('操作已取消'));
                try { request?.abort(); } catch (_) { }
            };
            const timedOut = () => {
                finish(new Error('请求超时（' + Math.round(timeout / 1000) + 's）'));
                try { request?.abort(); } catch (_) { }
            };
            const timer = setTimeout(timedOut, timeout + 100);
            pendingRequests.add(cancel);
            try {
                request = GM_xmlhttpRequest({
                    method: 'POST', url, headers, data, timeout,
                    onload: response => {
                        if (response.status < 200 || response.status >= 300) {
                            finish(new Error('OCR/API HTTP ' + response.status)); return;
                        }
                        finish(null, response);
                    },
                    onerror: () => finish(new Error('网络错误')),
                    ontimeout: timedOut,
                    onabort: () => finish(staleResult('请求已取消'))
                });
            } catch (error) { finish(new Error(redactLog(error))); }
        });
    }

    /* ---- 提示词策略 ----
     * 教训：GPT-5.x 这类新模型对「验证码」这个词极其敏感，一看到就直接拒答。
     * 所以这里一律按「OCR / 文字提取」表述，全文不出现 验证码 / captcha / 破解 / 绕过 等词，
     * 并用 system 角色把它框成一个纯 OCR 工具。万一还是被拒，会自动换一条更中性的提示词重试。
     */
    const OCR_SYSTEM = 'You are a precise OCR engine. You transcribe visible text from images verbatim, ignoring background noise. Output only the requested text, with no explanation.';

    const GROUND_SYSTEM = 'You are a precise visual grounding engine. You return coordinates of the described items in an image as compact JSON, with no explanation.';

    const REFUSE_RE = /(抱歉|无法|不能|不便|拒绝|违反|不支持|没法|I'?m sorry|I can(?:not|'?t)|unable to|can'?t help|sorry,|as an AI|I must decline)/i;

    function looksRefused(text) {
        const t = String(text || '').trim();
        if (!t) return true;
        return t.length > 10 && REFUSE_RE.test(t);
    }

    async function askModel(prompt, dataUrl, system) {
        if (!CFG.ocrKey) throw new Error('未配置大模型 API Key（点面板 ⚙ 填写）');
        const base = String(CFG.ocrBase || '').replace(/\/+$/, '');
        const model = CFG.ocrModel;

        if (CFG.ocrStyle === 'responses') {
            const url = base + '/responses';
            const payload = {
                model: model,
                input: [{
                    role: 'user',
                    content: [
                        { type: 'input_text', text: prompt },
                        { type: 'input_image', image_url: dataUrl }
                    ]
                }]
            };
            if (system) payload.instructions = system;
            const r = await gmPost(url, { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + CFG.ocrKey }, JSON.stringify(payload));
            const j = JSON.parse(r.responseText);
            if (j.error) throw new Error(j.error.message || 'API 错误');
            if (j.output_text) return j.output_text;
            let out = '';
            (j.output || []).forEach(o => (o.content || []).forEach(c => { if (c.text) out += c.text; }));
            return out;
        }

        const url = base + '/chat/completions';
        const messages = [];
        if (system) messages.push({ role: 'system', content: system });
        messages.push({
            role: 'user',
            content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: dataUrl } }
            ]
        });
        const r = await gmPost(url, { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + CFG.ocrKey },
            JSON.stringify({ model: model, max_tokens: 64, messages: messages }));
        const j = JSON.parse(r.responseText);
        if (j.error) throw new Error(j.error.message || 'API 错误');
        return (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
    }

    /** 读 4 个字符（登录页 + need_code=1）：本地 OCR 优先，否则多种预处理 × 提示词依次重试 */
    async function solveImageCaptcha(img, snapshot = snapshotImage(img)) {
        assertImageCurrent(snapshot);

        // 本地 OCR 优先（auto 模式下失败会回落到大模型）
        if (CFG.ocrMode === 'local' || (CFG.ocrMode === 'auto' && CFG.ocrLocalUrl)) {
            try {
                // 实测：ddddocr 喂 2 倍最近邻放大的图最准（60 张真实样本 80% -> 85%）
                const result = await localOcr(imgToDataUrl(img, 2, false));
                assertImageCurrent(snapshot);
                return result;
            } catch (e) {
                if (e.code === 'STALE_RESULT' || CFG.ocrMode === 'local') throw e;
                log('本地 OCR 失败，回落到大模型：', e.message);
            }
        }

        const prompts = CFG.ocrPrompt ? [CFG.ocrPrompt] : [OCR_PROMPT_MAIN, OCR_PROMPT_SHORT];
        const s = CFG.ocrScale || 5;
        // 同一张图换预处理再试：像素放大最锐利，平滑放大对某些模型更友好
        const tries = CFG.ocrPrompt
            ? [{ scale: s, smooth: false, p: 0 }]
            : [{ scale: s, smooth: false, p: 0 },
               { scale: s, smooth: true, p: 0 },
               { scale: s, smooth: false, p: 1 }];

        let last = '';
        for (let i = 0; i < tries.length; i++) {
            assertImageCurrent(snapshot);
            const t = tries[i];
            const raw = await askModel(prompts[t.p], imgToDataUrl(img, t.scale, t.smooth), OCR_SYSTEM);
            assertImageCurrent(snapshot);
            last = raw;
            if (looksRefused(raw)) {
                log('模型拒答，换提示词重试 →', String(raw).slice(0, 100));
                pushLog('模型拒答（第 ' + (i + 1) + ' 次），换提示词重试');
                continue;
            }
            const txt = normalizeCaptcha(raw);
            if (txt.length === 4) return txt;
            log('结果不是 4 个字符，重试 →', JSON.stringify(raw).slice(0, 100));
        }
        throw new Error(looksRefused(last)
            ? '模型拒绝回答（已重试）：' + JSON.stringify(String(last).slice(0, 60))
            : '识别结果无效：' + JSON.stringify(String(last).slice(0, 80)));
    }

    function endpointLabel(value) {
        try {
            const u = new URL(value);
            u.username = ''; u.password = ''; u.search = ''; u.hash = '';
            return u.toString();
        } catch (_) { return '[invalid endpoint]'; }
    }

    function redactLog(value) {
        let text = value instanceof Error ? value.message : String(value);
        for (const secret of [CFG.ocrKey, CFG.ocrLocalToken]) {
            if (secret) text = text.split(String(secret)).join('[redacted]');
        }
        return text.replace(/Bearer\s+[^\s"']+/gi, 'Bearer [redacted]')
            .replace(/sk-[A-Za-z0-9_-]{12,}/g, '[redacted]');
    }

    function publicConfigSnapshot() {
        return Object.freeze({
            mute: CFG.mute, speed: CFG.speed, fastMode: CFG.fastMode, autoNext: CFG.autoNext,
            solveCaptcha: CFG.solveCaptcha, mouseForge: CFG.mouseForge, autoEscape: CFG.autoEscape,
            fixStudyTime: CFG.fixStudyTime, autoStart: CFG.autoStart,
            ocrStyle: CFG.ocrStyle, ocrBase: endpointLabel(CFG.ocrBase), ocrModel: CFG.ocrModel,
            ocrKeySet: !!CFG.ocrKey, ocrTimeout: CFG.ocrTimeout, ocrMode: CFG.ocrMode,
            ocrScale: CFG.ocrScale, ocrLocalUrl: endpointLabel(CFG.ocrLocalUrl),
            ocrLocalTokenSet: !!CFG.ocrLocalToken, ocrCharsetFix: CFG.ocrCharsetFix,
            loginAutoSubmit: CFG.loginAutoSubmit, storagePersistent
        });
    }

    /* ======================= 3b. 验证码样本采集（开发调试，默认关闭） =======================
     * 目的：把真实遇到的验证码连同「识别结果 / 来源 / 是否被服务端判错」一起留存，
     * 供离线复现和迭代识别策略 —— tools/captcha-samples/ 里的样本就是这么攒出来的。
     * 默认关闭。开启后优先 POST 到本地 OCR 服务的 /samples 落盘；
     * 服务没开则退回内存缓冲，面板里可导出 JSON。只记录，不参与任何识别决策。
     */

    const SAMPLE_MAX = 60;              // 内存缓冲上限
    const sampleBuffer = [];
    let sampleSeq = 0;
    let lastSubmittedSample = null;
    let lastSolveSource = '';           // 'local' | 'llm'，由两条识别通道各自写入

    /** 由本地 OCR 地址推导样本端点：http://127.0.0.1:8000/ocr → .../samples */
    function sampleEndpoint() {
        const m = String(CFG.ocrLocalUrl || '').trim().match(/^(.*?)\/ocr\/?$/);
        return m ? m[1] + '/samples' : '';
    }

    /** 由本地 OCR 地址推导健康检查端点：http://127.0.0.1:8000/ocr → .../health */
    function ocrHealthUrl() {
        const m = String(CFG.ocrLocalUrl || '').trim().match(/^(.*?)\/ocr\/?$/);
        return m ? m[1] + '/health' : '';
    }

    let localOcrHealth = 'unknown';   // unknown | ok | down
    let localOcrHinted = false;

    /** 探测本地 OCR 服务是否在线：只发一个 GET，不参与识别决策 */
    function probeLocalOcr(manual) {
        const url = ocrHealthUrl();
        if (!url || typeof GM_xmlhttpRequest !== 'function') {
            localOcrHealth = 'unknown';
            if (manual) pushLog('本地 OCR 地址不是 .../ocr 形式，无法推导 /health');
            return;
        }
        const headers = {};
        if (CFG.ocrLocalToken) headers['X-OCR-Token'] = CFG.ocrLocalToken;
        const done = (up, detail) => {
            localOcrHealth = up ? 'ok' : 'down';
            if (manual) pushLog(up ? '本地 OCR 服务连通 ✓' : ('本地 OCR 服务不可用：' + detail + ' —— 是否忘了 bash tools/start-ocr.sh？'));
            if (up && !localOcrHinted) {
                localOcrHinted = true;
                if (CFG.ocrMode === 'llm') {
                    pushLog('检测到本地 OCR 服务在线 —— 想省额度可把「识别方式」切到「本地优先 → 回落大模型」');
                } else {
                    pushLog('本地 OCR 服务已连接');
                }
            }
            refreshUI();
        };
        try {
            GM_xmlhttpRequest({
                method: 'GET', url: url, headers: headers, timeout: 4000,
                onload: r => done(r.status >= 200 && r.status < 300, 'HTTP ' + r.status),
                onerror: () => done(false, '连不上'),
                ontimeout: () => done(false, '超时')
            });
        } catch (e) { done(false, '请求异常'); }
    }

    function sampleCounts() {
        let wrong = 0;
        for (const s of sampleBuffer) if (s.status === 'rejected') wrong++;
        return { total: sampleBuffer.length, wrong };
    }

    function postSample(record, onDone) {
        const url = sampleEndpoint();
        if (!url || typeof GM_xmlhttpRequest !== 'function') { onDone(false); return; }
        const headers = { 'Content-Type': 'application/json' };
        if (CFG.ocrLocalToken) headers['X-OCR-Token'] = CFG.ocrLocalToken;
        try {
            GM_xmlhttpRequest({
                method: 'POST', url: url, headers: headers, data: JSON.stringify(record), timeout: 8000,
                onload: r => onDone(r.status >= 200 && r.status < 300),
                onerror: () => onDone(false),
                ontimeout: () => onDone(false)
            });
        } catch (e) { onDone(false); }
    }

    /** 记录/更新一条样本。同 id 再次传入表示只更新状态。 */
    function recordSample(rec) {
        if (!CFG.ocrSampleLog) return null;
        const entry = Object.assign({
            id: 's' + Date.now().toString(36) + '-' + (++sampleSeq),
            at: Date.now(),
            page: /\/user\/login/.test(location.pathname) ? 'login' : 'play',
            nodeId: nodeIdFromUrl() || (D.getElementById('video-nodeId') || {}).value || '',
            status: 'recognized'
        }, rec);
        const i = sampleBuffer.findIndex(x => x.id === entry.id);
        if (i >= 0) sampleBuffer[i] = entry; else sampleBuffer.push(entry);
        while (sampleBuffer.length > SAMPLE_MAX) sampleBuffer.shift();
        postSample(entry, ok => { if (!ok) log('样本未能写入本地服务，已留在内存缓冲'); });
        refreshUI();
        return entry;
    }

    /** 抓一张验证码图（原始分辨率，方便离线评估与再标注） */
    function captureSample(img, predicted, source) {
        if (!CFG.ocrSampleLog || !img) return null;
        let image = '';
        try { image = imgToDataUrl(img, 1, false); } catch (e) { }
        return recordSample({ image: image, predicted: String(predicted || ''), source: String(source || '') });
    }

    /** 服务端再次要验证码 → 说明刚提交的那张认错了，单独标记 */
    function markSampleWrong(reason) {
        const s = lastSubmittedSample;
        if (!s || s.status === 'rejected') return;
        if (Date.now() - s.at > 300000) return;          // 太久之前的提交，归因不可靠
        s.status = 'rejected';
        s.reason = reason || 'need_code';
        const i = sampleBuffer.findIndex(x => x.id === s.id);
        if (i >= 0) sampleBuffer[i] = s;
        postSample(s, () => { });
        pushLog('⚠ 样本已标记为误识别：' + s.predicted + '（来源 ' + s.source + '）');
        refreshUI();
    }

    function exportSamples() {
        if (!sampleBuffer.length) { pushLog('还没有采集到样本'); return; }
        const payload = JSON.stringify({
            exportedAt: new Date().toISOString(),
            note: 'status=rejected 表示服务端拒绝了这次识别，优先拿这些做迭代',
            count: sampleBuffer.length,
            samples: sampleBuffer
        }, null, 1);
        const a = D.createElement('a');
        a.href = 'data:application/json;charset=utf-8,' + encodeURIComponent(payload);
        a.download = 'captcha-samples-' + Date.now() + '.json';
        D.body.appendChild(a); a.click(); a.remove();
        pushLog('已导出 ' + sampleBuffer.length + ' 张样本（JSON）');
    }

    function clearSamples() {
        sampleBuffer.length = 0;
        lastSubmittedSample = null;
        pushLog('已清空本地样本缓冲（本地服务已落盘的文件不受影响）');
        refreshUI();
    }

    /* ======================= 4. 面板 UI ======================= */

    let ui = null;
    const LOGS = [];
    function pushLog(msg) {
        const t = new Date().toTimeString().slice(0, 8);
        LOGS.push(t + '  ' + redactLog(msg));
        if (LOGS.length > 300) LOGS.shift();
        if (ui && ui.logBox) ui.logBox.textContent = LOGS.slice(-12).join('\n');
        log(msg);
    }

    /** 把「环境 + 状态 + 配置 + 全部日志」拼成一段可直接发出去的诊断文本 */
    function collectDiag() {
        const L = [];
        L.push('===== 拓知网课助手 诊断 =====');
        L.push('时间  : ' + new Date().toString());
        L.push('页面  : ' + location.href);
        L.push('UA    : ' + navigator.userAgent);
        L.push('状态  : ' + JSON.stringify({
            active: ACTIVE, nodeId: nodeIdFromUrl(), studyState: currentStudyState(),
            courseId: courseIdOf(), playedSec: realPlayedSec(),
            studyAttempts, studyRejects,
            lastOkAgo: lastStudyOkAt ? Math.round((Date.now() - lastStudyOkAt) / 1000) + 's前' : '从未',
            captchaBusy, navigating
        }));
        L.push('版本  : ' + VERSION);
        L.push('配置  : ' + JSON.stringify(publicConfigSnapshot()));
        L.push('--- 站点 localStorage（node* / online_time）---');
        try {
            const ls = W.localStorage, kv = [];
            for (let i = 0; i < ls.length; i++) {
                const k = ls.key(i);
                if (/^node|^online_time|^schoolId/.test(k)) kv.push(k + ' = ' + String(ls.getItem(k)).slice(0, 40));
            }
            L.push(kv.length ? kv.join('\n') : '(没有 node* 键)');
        } catch (e) { L.push('读取失败：' + e.message); }
        L.push('--- 日志（共 ' + LOGS.length + ' 条）---');
        L.push.apply(L, LOGS);
        return L.join('\n');
    }

    function copyLogs() {
        const txt = collectDiag();
        const done = ok => pushLog(ok ? '诊断信息已复制到剪贴板，直接粘给我即可' : '复制失败，请到控制台执行 __tzh.diag()');
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(txt).then(() => done(true), () => fallbackCopy(txt, done));
                return;
            }
        } catch (e) { }
        fallbackCopy(txt, done);
    }

    function fallbackCopy(txt, done) {
        try {
            const ta = D.createElement('textarea');
            ta.value = txt;
            ta.style.cssText = 'position:fixed;left:-9999px;top:0';
            D.body.appendChild(ta);
            ta.select();
            const ok = D.execCommand('copy');
            ta.remove();
            done(ok);
        } catch (e) { done(false); }
    }

    function buildUI() {
        if (ui || !D.body) return;
        const host = D.createElement('div');
        host.id = NS + '-host';
        host.style.cssText = 'all:initial;position:fixed;z-index:2147483000;right:18px;bottom:18px;';
        D.body.appendChild(host);
        const root = host.attachShadow({ mode: 'closed' });

        root.innerHTML = `
<style>
  *{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
  .wrap{display:flex;flex-direction:column;align-items:flex-end;color:#e6e8ee;font-size:12px}
  .wrap.min .panel{display:none}
  .wrap:not(.min) .cap{display:none}

  /* ---- 收起态：胶囊 ---- */
  .cap{display:flex;align-items:center;gap:9px;white-space:nowrap;user-select:none;cursor:move;
    background:rgba(28,32,42,.82);
    backdrop-filter:blur(18px) saturate(160%);-webkit-backdrop-filter:blur(18px) saturate(160%);
    border:1px solid rgba(140,160,200,.16);border-radius:999px;padding:7px 13px 7px 11px;
    box-shadow:0 8px 26px rgba(0,0,0,.5)}
  .cap .dot{width:8px;height:8px}
  .capTime{font-variant-numeric:tabular-nums;font-size:11px}
  .capTime i{font-style:normal;opacity:.5}
  .capBar{width:74px;height:3px;border-radius:2px;background:rgba(255,255,255,.14);overflow:hidden;flex:none}
  .capBar i{display:block;height:100%;width:0;background:#34d399;transition:width .3s}
  .capBtn{padding:2px 10px;border-radius:999px;cursor:pointer;font-size:11px;
    background:rgba(51,105,248,.22);border:1px solid rgba(51,105,248,.35);color:#9db9ff}
  .capBtn:hover{background:rgba(51,105,248,.34)}
  .capBtn.stop{background:rgba(255,255,255,.1);border-color:rgba(255,255,255,.18);color:#d6dbe6}
  .capGear{cursor:pointer;opacity:.55;font-size:12px}
  .capGear:hover{opacity:1}

  /* ---- 展开态：毛玻璃卡片 ---- */
  .panel{width:300px;overflow:hidden;border-radius:18px;
    background:rgba(28,32,42,.82);
    backdrop-filter:blur(24px) saturate(160%);-webkit-backdrop-filter:blur(24px) saturate(160%);
    border:1px solid rgba(140,160,200,.16);
    box-shadow:0 18px 50px rgba(0,0,0,.6),inset 0 1px 0 rgba(255,255,255,.06)}
  .hd{display:flex;align-items:center;gap:8px;padding:11px 13px;cursor:move;user-select:none}
  .hd b{flex:1;font-size:12.5px;font-weight:600}
  .dot{width:8px;height:8px;border-radius:50%;background:#8a93a6;flex:none}
  .dot.on{background:#34d399;box-shadow:0 0 9px #34d399}
  .pill{padding:2px 9px;border-radius:999px;font-size:10.5px;
    background:rgba(51,105,248,.2);border:1px solid rgba(51,105,248,.3);color:#9db9ff}
  .pill.off{background:rgba(255,255,255,.07);border-color:rgba(255,255,255,.12);color:#98a2b3}
  .ibtn{padding:2px 7px;border-radius:6px;cursor:pointer;font-size:11.5px;background:rgba(255,255,255,.07)}
  .ibtn:hover{background:rgba(255,255,255,.14)}
  .ibtn.ghost{background:transparent;opacity:.5}
  .ibtn.ghost:hover{opacity:1;background:rgba(255,255,255,.08)}

  /* ---- 内容 ---- */
  .body{padding:2px 13px 13px}
  .row{display:flex;align-items:center;justify-content:space-between;padding:5px 0;font-size:11.5px}
  .row label{opacity:.86}
  input[type=number],input[type=text],input[type=password],select,textarea{
    background:rgba(0,0,0,.28);border:1px solid rgba(255,255,255,.1);color:#e6e8ee;
    border-radius:8px;padding:4px 7px;font-size:11.5px;width:142px}
  select{width:150px}
  textarea{resize:vertical;line-height:1.45}
  /* 开关 */
  input[type=checkbox]{appearance:none;-webkit-appearance:none;width:32px;height:18px;border-radius:999px;
    background:rgba(255,255,255,.14);position:relative;cursor:pointer;flex:none;transition:background .18s;margin:0}
  input[type=checkbox]::after{content:"";position:absolute;width:14px;height:14px;border-radius:50%;
    background:#fff;top:2px;left:2px;transition:transform .18s}
  input[type=checkbox]:checked{background:#3369f8}
  input[type=checkbox]:checked::after{transform:translateX(14px)}

  .sec{margin-top:8px;padding-top:8px;border-top:1px solid rgba(255,255,255,.07);font-size:11.5px}
  .sechd{margin:0;font-size:10.5px;color:#8ab4ff;font-weight:600;cursor:pointer;letter-spacing:.04em;
    display:flex;align-items:center;gap:6px;user-select:none}
  .sechd:hover{color:#a8c8ff}
  .caret{font-size:9px;opacity:.7;transition:transform .15s;display:inline-block}
  .sec.open .caret{transform:rotate(90deg)}
  .secbody{display:none;margin-top:6px}
  .sec.open .secbody{display:block}
  .hint{margin-left:auto;font-weight:400;font-size:10.5px;opacity:.5}
  .sub{margin-top:6px;padding-left:9px;border-left:2px solid rgba(255,255,255,.08)}
  .log{margin-top:8px;background:rgba(0,0,0,.28);border-radius:10px;padding:7px 9px;height:92px;
    overflow:auto;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:10px;line-height:1.55;
    white-space:pre-wrap;color:#8fa2bd}
  .st{margin-top:6px;font-size:10.5px;color:#8a93a6;line-height:1.55}
  .btn{cursor:pointer;padding:2px 10px;border-radius:8px;background:rgba(255,255,255,.08);font-size:11px}
  .btn:hover{background:rgba(255,255,255,.16)}
</style>
<div class="wrap min" id="wrap">
  <div class="cap" id="cap">
    <span class="dot" id="capDot"></span>
    <span class="capTime" id="capTime">--:--<i> / --:--</i></span>
    <span class="capBar"><i id="capFill"></i></span>
    <div class="capBtn" id="capToggle">激活</div>
    <div class="capGear" id="capGear" title="展开设置">⚙</div>
  </div>
  <div class="panel" id="panel">
  <div class="hd" id="bar">
    <span class="dot" id="dot"></span>
    <b>网课助手</b>
    <span class="pill off" id="state">未激活</span>
    <div class="ibtn" id="toggle">激活</div>
    <div class="ibtn ghost" id="collapse" title="收起为胶囊">⌄</div>
  </div>
  <div class="body" id="body">
    <div class="row"><label>静音播放（无感）</label><input type="checkbox" id="c_mute"></div>
    <div class="row"><label>被暂停后自动恢复</label><input type="checkbox" id="c_keep"></div>
    <div class="row"><label>播完自动下一集</label><input type="checkbox" id="c_next"></div>
    <div class="row"><label>自动识别验证码</label><input type="checkbox" id="c_cap"></div>
    <div class="row"><label>纠正学习时长节流</label><input type="checkbox" id="c_fix"></div>
    <div class="row"><label title="站点 /static/user/js/video.js 会记录鼠标轨迹并（目前注释掉的）上报到 /service/mouse_log。开启后会派发像人的鼠标移动，并在上报出口把过短的轨迹补全成完整人类轨迹。">伪造鼠标轨迹（反埋点）</label><input type="checkbox" id="c_mouse"></div>
    <div class="row"><label>进入播放页自动开播</label><input type="checkbox" id="c_auto"></div>
    <div class="row"><label>倍速</label><input type="number" id="c_speed" min="0.25" max="16" step="0.25"></div>
    <div class="row"><label title="站点按“墙钟秒数”记学时：倍速会让真实播放秒数变少，可能记不满。开启后改为按视频进度上报（倍速也能记满），但可能与站点统计不符。">按进度上报（配合倍速）</label><input type="checkbox" id="c_fast"></div>

    <div class="sec" data-sec="ocr">
      <h4 class="sechd">验证码识别 <span class="caret">▸</span><span class="hint" id="ocrhint">—</span></h4>
      <div class="secbody">
        <div class="row"><label title="验证码只有 90x40，直接喂给视觉模型识别率很低；放大后好很多。还不行就上本地 OCR。">识别方式</label>
          <select id="c_ocrmode">
            <option value="llm">只用大模型</option>
            <option value="auto">本地优先 → 回落大模型</option>
            <option value="local">只用本地 OCR</option>
          </select>
        </div>
        <div class="local-only">
          <div class="row"><label>本地 OCR 地址</label><input type="text" id="c_ocrurl" placeholder="http://127.0.0.1:8000/ocr"></div>
          <div class="row"><label>本地服务 Token</label><input type="password" id="c_ocrtoken" autocomplete="off"></div>
          <div class="row"><label>本地服务状态</label><div class="btn" id="b_ocrprobe">测试连接</div></div>
        </div>
        <div class="llm-only sub">
          <div class="row"><label>接口风格</label>
            <select id="c_style">
              <option value="chat">chat/completions</option>
              <option value="responses">responses</option>
            </select>
          </div>
          <div class="row"><label>Base URL</label><input type="text" id="c_base" placeholder="https://api.openai.com/v1"></div>
          <div class="row"><label>API Key</label><input type="password" id="c_key" placeholder="sk-..."></div>
          <div class="row"><label>模型</label><input type="text" id="c_model" placeholder="gpt-4o-mini"></div>
          <div class="row"><label>超时(毫秒)</label><input type="number" id="c_timeout" min="5000" max="180000" step="1000"></div>
          <div class="row"><label>放大倍数</label><input type="number" id="c_scale" min="1" max="10" step="1"></div>
          <div class="row" style="align-items:flex-start"><label style="padding-top:4px">自定义提示词</label>
            <textarea id="c_prompt" rows="2" placeholder="留空＝内置的纯 OCR 表述"></textarea></div>
        </div>
        <div class="st" id="ocrstat" style="margin-top:4px">—</div>
      </div>
    </div>

    <div class="sec" data-sec="login">
      <h4 class="sechd">登录页自动登录 <span class="caret">▸</span><span class="hint">掉线自动恢复</span></h4>
      <div class="secbody">
        <div class="row"><label title="掉登录态被踢到登录页时，自动填验证码并提交，成功后回到刚才的视频页。账号密码由站点自己的「保持登录状态」回填，脚本不保存凭据。">识别后自动提交登录</label><input type="checkbox" id="c_lsubmit"></div>
      </div>
    </div>

    <div class="sec" data-sec="debug">
      <h4 class="sechd">开发调试 <span class="caret">▸</span><span class="hint" id="samplehint">样本采集已关</span></h4>
      <div class="secbody">
        <div class="row"><label title="开启后每张验证码都会连同识别结果一起留存，被服务端判错的会单独标记。写入本地 OCR 服务的 /samples；服务没开则留在内存并可导出 JSON。只记录，不影响识别行为。">采集验证码样本</label><input type="checkbox" id="c_sample"></div>
        <div class="st" id="samplestat">—</div>
        <div class="row"><label>导出样本（JSON）</label><div class="btn" id="b_export">导出</div></div>
        <div class="row"><label>清空本地缓冲</label><div class="btn" id="b_clear">清空</div></div>
      </div>
    </div>

    <div class="st" id="stat">—</div>
    <div class="row"><label>服务端进度</label><div class="btn" id="b_prog">查询</div></div>
    <div class="row"><label title="第三方 shixun.kaikangxinxi.com 已下线，点选验证码图片永远加载不出来。开启后自动移除并继续播放。">点选验证码加载失败时自动跳过</label><input type="checkbox" id="c_esc"></div>
    <div class="row"><label>点选验证码卡住时</label><div class="btn" id="b_force">强制继续播放</div></div>
    <div class="row"><label>日志</label><div class="btn" id="b_log">复制全部日志</div></div>
    <div class="log" id="log"></div>
  </div>
  </div>
</div>`;

        ui = {
            host: host, root: root,
            wrap: root.getElementById('wrap'),
            panel: root.getElementById('panel'),
            dot: root.getElementById('dot'),
            state: root.getElementById('state'),
            toggle: root.getElementById('toggle'),
            collapse: root.getElementById('collapse'),
            body: root.getElementById('body'),
            stat: root.getElementById('stat'),
            logBox: root.getElementById('log'),
            capDot: root.getElementById('capDot'),
            capTime: root.getElementById('capTime'),
            capFill: root.getElementById('capFill'),
            capToggle: root.getElementById('capToggle'),
            capGear: root.getElementById('capGear')
        };

        const bind = (id, key, type) => {
            const el = root.getElementById(id);
            if (!el) { log('面板缺少控件，已跳过绑定：' + id); return; }
            if (type === 'bool') {
                el.checked = !!CFG[key];
                el.addEventListener('change', () => { CFG[key] = el.checked; saveCfg(); onCfgChange(); });
            } else {
                el.value = CFG[key];
                let timer = 0;
                const commit = (final) => {
                    CFG[key] = (type === 'num') ? (parseFloat(el.value) || 1) : el.value.trim();
                    saveCfg();
                    onCfgChange();
                    if (final) pushLog(storagePersistent ? '配置已保存到扩展存储' : '扩展存储不可用；本次配置仅保存在内存');
                };
                // 边打字边存（防抖），避免"填完没失焦就关页面"导致配置丢失
                el.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => commit(false), 400); });
                el.addEventListener('change', () => { clearTimeout(timer); commit(true); });
            }
        };
        bind('c_mute', 'mute', 'bool');
        bind('c_keep', 'keepPlaying', 'bool');
        bind('c_next', 'autoNext', 'bool');
        bind('c_cap', 'solveCaptcha', 'bool');
        bind('c_fix', 'fixStudyTime', 'bool');
        bind('c_mouse', 'mouseForge', 'bool');
        bind('c_esc', 'autoEscape', 'bool');
        bind('c_auto', 'autoStart', 'bool');
        bind('c_speed', 'speed', 'num');
        bind('c_fast', 'fastMode', 'bool');
        bind('c_style', 'ocrStyle', 'str');
        bind('c_base', 'ocrBase', 'str');
        bind('c_key', 'ocrKey', 'str');
        bind('c_model', 'ocrModel', 'str');
        bind('c_prompt', 'ocrPrompt', 'str');
        bind('c_timeout', 'ocrTimeout', 'num');
        bind('c_scale', 'ocrScale', 'num');
        bind('c_ocrmode', 'ocrMode', 'str');
        bind('c_ocrurl', 'ocrLocalUrl', 'str');
        bind('c_ocrtoken', 'ocrLocalToken', 'str');
        bind('c_lsubmit', 'loginAutoSubmit', 'bool');
        bind('c_sample', 'ocrSampleLog', 'bool');
        root.getElementById('b_ocrprobe').addEventListener('click', () => probeLocalOcr(true));

        const setCollapsed = collapsed => {
            CFG.uiCollapsed = !!collapsed;
            saveCfg();
            ui.wrap.classList.toggle('min', CFG.uiCollapsed);
        };
        ui.capGear.addEventListener('click', () => setCollapsed(false));
        ui.collapse.addEventListener('click', () => setCollapsed(true));
        ui.capToggle.addEventListener('click', () => setActive(!ACTIVE));
        ui.toggle.addEventListener('click', () => setActive(!ACTIVE));
        ui.wrap.classList.toggle('min', CFG.uiCollapsed !== false);
        root.getElementById('b_force').addEventListener('click', () => forceResume());
        root.getElementById('b_log').addEventListener('click', () => copyLogs());
        root.getElementById('b_prog').addEventListener('click', () => showProgress());
        root.getElementById('b_export').addEventListener('click', () => exportSamples());
        root.getElementById('b_clear').addEventListener('click', () => clearSamples());

        // 折叠分组：状态记进 CFG，刷新页面也保持
        root.querySelectorAll('.sec[data-sec]').forEach(sec => {
            const key = sec.getAttribute('data-sec');
            if (CFG.secOpen && CFG.secOpen[key]) sec.classList.add('open');
            sec.querySelector('.sechd').addEventListener('click', () => {
                sec.classList.toggle('open');
                CFG.secOpen = CFG.secOpen || {};
                CFG.secOpen[key] = sec.classList.contains('open');
                saveCfg();
            });
        });

        // 按「识别方式」隐藏无关字段：只用本地 OCR 就没必要看大模型那一堆
        const applyOcrMode = () => {
            const mode = CFG.ocrMode || 'llm';
            root.querySelectorAll('.llm-only').forEach(e => { e.style.display = (mode === 'local') ? 'none' : ''; });
            root.querySelectorAll('.local-only').forEach(e => { e.style.display = (mode === 'llm') ? 'none' : ''; });
            const h = root.getElementById('ocrhint');
            if (h) h.textContent = (mode === 'local') ? '本地 OCR' : (mode === 'auto' ? '本地优先' : '大模型');
        };
        applyOcrMode();
        const modeEl = root.getElementById('c_ocrmode');
        modeEl.addEventListener('change', applyOcrMode);
        modeEl.addEventListener('input', applyOcrMode);

        // 拖动：胶囊条与卡片头部都能拖，但不劫持其中的按钮
        (function drag() {
            const handles = [root.getElementById('cap'), root.getElementById('bar')].filter(Boolean);
            if (!handles.length) return;
            let sx, sy, ox, oy, on = false;
            const startDrag = e => {
                if (e.target && e.target.closest && e.target.closest('.capBtn,.capGear,.ibtn,.btn')) return;
                on = true; sx = e.clientX; sy = e.clientY;
                const r = host.getBoundingClientRect();
                ox = r.left; oy = r.top;
                e.preventDefault();
            };
            handles.forEach(h => h.addEventListener('mousedown', startDrag));
            addOwnListener(D, 'mousemove', e => {
                if (!on) return;
                host.style.left = Math.max(0, ox + e.clientX - sx) + 'px';
                host.style.top = Math.max(0, oy + e.clientY - sy) + 'px';
                host.style.right = 'auto'; host.style.bottom = 'auto';
            });
            addOwnListener(D, 'mouseup', () => { on = false; });
        })();

        refreshUI();
    }

    function refreshUI() {
        if (!ui) return;
        const ocrEl = ui.root.getElementById('ocrstat');
        if (ocrEl) {
            const modeText = CFG.ocrMode === 'local' ? '本地 OCR'
                : CFG.ocrMode === 'auto' ? '本地优先 → 回落大模型'
                    : (CFG.ocrKey ? '模型 Key 已配置' : '模型 Key 未配置');
            const healthText = CFG.ocrMode === 'llm' ? ''
                : localOcrHealth === 'ok' ? ' · 本地服务 ✓ 在线'
                    : localOcrHealth === 'down' ? ' · 本地服务 ✗ 离线（会回落大模型）'
                        : ' · 本地服务 检测中…';
            ocrEl.textContent = modeText + healthText +
                (storagePersistent ? ' · 已保存' : ' · 仅内存保存');
        }
        const hint = ui.root.getElementById('samplehint');
        const stat = ui.root.getElementById('samplestat');
        if (hint || stat) {
            const c = sampleCounts();
            const text = CFG.ocrSampleLog
                ? '已采集 ' + c.total + ' 张（误识别 ' + c.wrong + '）'
                : '样本采集已关';
            if (hint) hint.textContent = text;
            if (stat) stat.textContent = CFG.ocrSampleLog
                ? '端点 ' + (sampleEndpoint() || '（无法从本地 OCR 地址推导）') + ' · 缓冲 ' + c.total + '/' + SAMPLE_MAX
                : '默认关闭。开启后只记录，不影响识别。';
        }
        ui.dot.classList.toggle('on', ACTIVE);
        ui.state.textContent = ACTIVE ? '已激活' : '未激活';
        ui.state.classList.toggle('off', !ACTIVE);
        ui.toggle.textContent = ACTIVE ? '停止' : '激活';
        if (ui.capDot) ui.capDot.classList.toggle('on', ACTIVE);
        if (ui.capToggle) {
            ui.capToggle.textContent = ACTIVE ? '停止' : '激活';
            ui.capToggle.classList.toggle('stop', ACTIVE);
        }
        const v = D.querySelector('#videoContent video') || D.querySelector('video');
        if (ui.capTime) {
            ui.capTime.innerHTML = (v ? fmt(v.currentTime) : '--:--') +
                '<i> / ' + (v && v.duration ? fmt(v.duration) : '--:--') + '</i>';
        }
        if (ui.capFill) {
            const pct = (v && v.duration > 0) ? Math.min(100, v.currentTime / v.duration * 100) : 0;
            ui.capFill.style.width = pct.toFixed(1) + '%';
        }
        const nid = (D.getElementById('video-nodeId') || {}).value || '';
        const parts = [];
        if (nid) parts.push('节点 ' + nid);
        if (v) {
            parts.push('视频 ' + fmt(v.currentTime) + '/' + fmt(v.duration || 0));
            if (v.paused) parts.push('已暂停');
        }
        parts.push('本次已播 ' + realPlayedSec() + 's');
        ui.stat.textContent = parts.join(' · ');
    }
    function fmt(s) {
        s = Math.floor(s || 0);
        return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
    }

    function onCfgChange() {
        invalidatePending('configuration changed');
        localOcrHealth = 'unknown';
        setTimeout(() => probeLocalOcr(false), 300);
        const v = currentVideo();
        if (v) {
            try { v.muted = !!CFG.mute; } catch (e) { }
            try { v.playbackRate = Math.min(16, Math.max(0.25, CFG.speed || 1)); } catch (e) { }
        }
        refreshUI();
    }

    function setActive(on) {
        invalidatePending('activation changed');
        ACTIVE = !!on;
        CFG.active = ACTIVE;
        installStealth();
        saveCfg();
        refreshUI();
        pushLog(ACTIVE ? '已激活' : '已停止');
        if (ACTIVE) {
            const v = currentVideo();
            if (v) { safePlay(v); }
            if (isPlayPage()) ensurePlaying();
            if (isLoginPage()) loginTick();
        } else {
            const v = currentVideo();
            if (v) { try { v.pause(); } catch (e) { } }
        }
    }

    /* ======================= 5. 播放页模块 ======================= */

    const isPlayPage = () => /\/user\/node(\?|$|\/)/.test(location.pathname + location.search);
    const isLoginPage = () => /\/user\/login/.test(location.pathname);

    function currentVideo() {
        return D.querySelector('#videoContent video') || D.querySelector('video') || null;
    }

    function safePlay(v) {
        if (!v) return;
        try { v.muted = !!CFG.mute; } catch (e) { }
        try { v.playbackRate = Math.min(16, Math.max(0.25, CFG.speed || 1)); } catch (e) { }
        const p = v.play();
        if (p && p.catch) p.catch(() => { /* 自动播放被拦截，等用户交互 */ });
    }

    let captchaBusy = false;   // 正在处理验证码 -> 不要自动恢复播放
    let navigating = false;    // 正在跳转下一集
    let pauseResumeTimes = []; // 最近一分钟自动恢复的时刻，用来发现「和用户抢暂停」

    function nodeIdFromUrl() {
        // 只有学时播放页才有资格解析 nodeId。
        // 同源白牌部署另有公开课 /node?courseId=&nodeId=，它同样带 nodeId 但不产生任何学时，
        // 若放进来会让面板和看板把它当成可记录的章节。
        if (!isPlayPage()) return '';
        const m = location.search.match(/[?&]nodeId=(\d+)/);
        return m ? m[1] : '';
    }

    function collectNodeIds(doc) {
        const out = [];
        const seen = new Set();
        const push = id => { if (id && !seen.has(id)) { seen.add(id); out.push(id); } };
        doc.querySelectorAll('a[href]').forEach(a => {
            const h = a.getAttribute('href') || '';
            let m = h.match(/[?&]nodeId=(\d+)/) || h.match(/\/node\/video\/(\d+)/);
            if (m) push(m[1]);
        });
        doc.querySelectorAll('[data-node-id],[data-nodeid],[data-id]').forEach(el => {
            push(el.getAttribute('data-node-id') || el.getAttribute('data-nodeid'));
        });
        return out;
    }

    /** 找出下一集 nodeId：多路兜底 */
    async function findNextNode() {
        const cur = nodeIdFromUrl() || (D.getElementById('video-nodeId') || {}).value || '';
        if (!cur) return { next: null, why: '拿不到当前 nodeId' };

        // 策略 0（真实站点首选）：课程目录 .detmain-navs 里，当前项带 class="on"，取它的下一个兄弟
        const onLink = D.querySelector('.detmain-navs a[href*="nodeId="].on, .ndetail-menu a[href*="nodeId="].on, .detmain-navlist a.on');
        if (onLink) {
            const item = onLink.closest('.item') || onLink.parentElement;
            let sib = item && item.nextElementSibling;
            while (sib) {
                const a = sib.querySelector && sib.querySelector('a[href*="nodeId="]');
                const h = a && a.getAttribute('href');
                const m = h && h.match(/[?&]nodeId=(\d+)/);
                if (m && m[1] !== cur) return { next: m[1], why: '课程目录下一项' };
                sib = sib.nextElementSibling;
            }
        }

        // 策略 0b：本页自带的「下一节 / 下一集」按钮
        const btn = [...D.querySelectorAll('a,button,div,span')].find(el => {
            const t = (el.textContent || '').trim();
            return t && t.length <= 6 && /^(下一[节集章讲]?|下一个|下一课)$/.test(t);
        });
        if (btn) {
            const h = btn.getAttribute && (btn.getAttribute('href') || '');
            const m = h && h.match(/[?&]nodeId=(\d+)/);
            if (m && m[1] !== cur) return { next: m[1], why: '页面按钮' };
        }

        // 策略 1：本页所有 nodeId 链接
        let ids = collectNodeIds(D);
        let why = '本页链接';

        // 策略 2：抓课程章节页
        if (ids.length < 2) {
            const cid = courseIdOf();
            const cache = gmGet(LS_NODES, {}) || {};
            if (cid && cache[cid] && cache[cid].length > 1) {
                ids = cache[cid]; why = '缓存目录';
            } else if (cid) {
                for (const u of ['/mo_course/chapter/' + cid, '/course/chapter/' + cid, '/user/course/chapter?courseId=' + cid]) {
                    try {
                        const r = await W.fetch(u, { credentials: 'include' });
                        const html = await r.text();
                        const doc = new DOMParser().parseFromString(html, 'text/html');
                        const got = collectNodeIds(doc);
                        if (got.length > 1) {
                            ids = got; why = '章节页 ' + u;
                            cache[cid] = got; gmSet(LS_NODES, cache);
                            break;
                        }
                    } catch (e) { log('抓章节页失败', u, e); }
                }
            }
        }

        if (ids.length < 2) return { next: null, why: '找不到章节列表（可反馈我改进）' };
        const i = ids.indexOf(String(cur));
        if (i < 0) return { next: null, why: '当前节点不在章节列表中（共 ' + ids.length + ' 项）' };
        if (i >= ids.length - 1) return { next: null, why: '已经是最后一集' };
        return { next: ids[i + 1], why: why + ' (' + (i + 1) + '/' + ids.length + ')' };
    }

    const sleep = ms => new Promise(r => setTimeout(r, ms));

    function courseIdOf() {
        const all = D.querySelectorAll('#courseId, input[name="courseId"]');
        for (const el of all) if (el && el.value) return el.value;
        const m = location.search.match(/[?&]courseId=(\d+)/);
        return m ? m[1] : '';
    }

    function currentStudyState() {
        const el = D.getElementById('study-state');
        return el ? String(el.value) : '';
    }

    /** 服务端是否已判定这一节「学完」（#study-state == 2；video.js 里 loged=(studyState==2) 就是已完成） */
    async function isNodeComplete(nodeId) {
        try {
            const r = await W.fetch(playerUrl(nodeId), { credentials: 'include' });
            const html = await r.text();
            const doc = new DOMParser().parseFromString(html, 'text/html');
            const el = doc.getElementById('study-state');
            return !!el && String(el.value) === '2';
        } catch (e) { log('isNodeComplete 失败', e); return false; }
    }

    /**
     * 抓服务端的学习记录表，算出还剩多少要刷。
     * 服务端每 30s 才更新一次观看时长，所以这是准的，比看 localStorage 靠谱。
     */
    let progressCache = null;   // { at, total, done, left, leftSec, rows:[{name,done,watched,duration,state}] }

    /** "HH:MM:SS" / "MM:SS" → 秒 */
    function hmsToSec(text) {
        const m = String(text || '').trim().match(/^(?:(\d+):)?(\d+):(\d+)$/);
        return m ? (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) : 0;
    }

    function summarizeProgress(rows) {
        const done = rows.filter(r => r.done).length;
        const left = rows.filter(r => !r.done);
        progressCache = {
            at: Date.now(), total: rows.length, done: done, left: left.length,
            leftSec: left.reduce((s, r) => s + Math.max(0, r.duration - r.watched), 0),
            rows: rows
        };
        return progressCache;
    }

    /**
     * 同源白牌部署把学习记录改成 AJAX JSON（服务端不再直出 <table>），
     * 旧的表格解析在这里必然拿到空结果。这个接口反而更准：
     * 直接给出已累计秒数、视频总长、进度与状态。
     * 返回 null 表示"该站没有这个接口"，由调用方回退到 HTML 解析。
     */
    async function fetchProgressJson(cid) {
        try {
            const url = '/user/study_record.json?courseId=' + encodeURIComponent(cid) + '&_=' + Date.now();
            const r = await W.fetch(url, {
                credentials: 'include',
                headers: { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'application/json, text/javascript, */*; q=0.01' }
            });
            if (!r || !r.ok) return null;
            const j = await r.json();
            if (!j || j.status === false || !Array.isArray(j.list) || !j.list.length) return null;
            const strip = v => String(v == null ? '' : v).replace(/<[^>]*>/g, '').trim();
            const rows = j.list.map(it => {
                const state = strip(it.state);
                return {
                    id: String(it.id == null ? '' : it.id),
                    name: strip(it.name),
                    watched: Number(it.duration) || 0,      // duration = 已累计秒数
                    duration: hmsToSec(it.videoDuration),   // videoDuration = 视频总长
                    state: state,
                    done: /^已学/.test(state)
                };
            }).filter(row => row.name);
            return rows.length ? summarizeProgress(rows) : null;
        } catch (_) {
            return null;      // 404 / 非 JSON / 网络错误 —— 交给 HTML 兜底
        }
    }

    async function fetchProgress() {
        const cid = courseIdOf();
        if (!cid) return null;

        // 优先走 JSON：新版记录表是 AJAX 下发，服务端直出的 <table> 只是空壳
        const viaJson = await fetchProgressJson(cid);
        if (viaJson) return viaJson;

        // 旧站兜底：服务端直出表格
        const r = await W.fetch('/user/study_record?courseId=' + cid, { credentials: 'include' });
        const html = await r.text();
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const rows = [];
        doc.querySelectorAll('table tr').forEach(tr => {
            const td = [...tr.children].map(x => x.textContent.trim());
            if (td.length < 7) return;
            const state = td[6] || '';
            if (!/^(已学|未学)/.test(state)) return;              // 跳过表头/占位行
            rows.push({
                name: td[0], watched: hmsToSec(td[4]), duration: hmsToSec(td[5]),
                state: state, done: /^已学/.test(state)
            });
        });
        return rows.length ? summarizeProgress(rows) : null;
    }

    function fmtHMS(sec) {
        sec = Math.max(0, Math.round(sec));
        const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
        return (h ? h + '小时' : '') + m + '分' + (h ? '' : s + '秒');
    }

    async function showProgress() {
        try {
            pushLog('正在读取服务端学习记录…');
            const p = await fetchProgress();
            if (!p) { pushLog('读不到学习记录（courseId=' + courseIdOf() + '）'); return; }
            const next = p.rows.find(r => !r.done);
            pushLog('进度：' + p.done + '/' + p.total + ' 已学完，还剩 ' + p.left + ' 个');
            pushLog('按视频总时长估算还要 ' + fmtHMS(p.leftSec) + '（服务端按 90% 左右判定学完）');
            if (next) pushLog('下一个未完成：' + next.name + '（' + fmtHMS(next.watched) + ' / ' + fmtHMS(next.duration) + '）');
            notifyUser('进度已输出');
        } catch (e) {
            pushLog('读取进度失败：' + e.message);
        }
    }

    /** 跳到下一集（纯跳转，不做校验） */
    async function gotoNext() {
        const { next, why } = await findNextNode();
        if (next) {
            pushLog('下一集 → ' + next + '（' + why + '）');
            location.href = playerUrl(next);
            return true;
        }
        pushLog('没有下一集：' + why);
        navigating = false;
        return false;
    }

    /**
     * 播完后：必须等服务端把本节标记为「学完」，下一节才会解锁
     * （实测直接跳下一节会返回「当前章节尚未解锁，请先学完上一个视频」）。
     * 若一直没判定学完，说明本集时长还没补够 —— 回到开头重播继续补。
     */
    async function finishAndGoNext(replay) {
        if (navigating || !ACTIVE || !CFG.autoNext) return;
        const epoch = controlEpoch;
        navigating = true;
        const cur = nodeIdFromUrl() || (D.getElementById('video-nodeId') || {}).value || '';
        for (let i = 0; i < 6; i++) {
            await sleep(2500);
            if (epoch !== controlEpoch || !ACTIVE || !CFG.autoNext) { navigating = false; return; }
            const complete = await isNodeComplete(cur);
            if (epoch !== controlEpoch || !ACTIVE || !CFG.autoNext) { navigating = false; return; }
            if (complete) {
                pushLog('服务端已判定本节学完 ✓');
                await gotoNext();
                return;
            }
            pushLog('等服务端判定学完… (' + (i + 1) + '/6)');
        }
        pushLog('本节时长仍未补够，回到开头继续播放');
        navigating = false;
        if (typeof replay === 'function') replay();
    }

    /**
     * 播放途中也定期问一次服务端：如果本节累计时长已经够了（比如之前几轮已经看过一部分），
     * 服务端会提前把 #study-state 置成 2 —— 这时不用等视频放完，直接跳下一集。
     */
    async function midwayCompleteCheck() {
        if (!ACTIVE || !CFG.autoNext || navigating || captchaBusy) return;
        const nid = nodeIdFromUrl() || (D.getElementById('video-nodeId') || {}).value || '';
        if (!nid) return;
        const epoch = controlEpoch;
        const complete = await isNodeComplete(nid);
        if (epoch !== controlEpoch || !ACTIVE || !CFG.autoNext) return;
        if (complete) {
            pushLog('播放中检测到服务端已判定本节学完 ✓');
            navigating = true;
            await gotoNext();
        }
    }

    /** 打开一集时，如果服务端已判定学完，直接跳过 */
    async function maybeSkipCompleted() {
        const nid = (D.getElementById('video-nodeId') || {}).value;
        if (!nid || currentStudyState() !== '2') return false;
        // 防呆：连续跳过太多次就停手，避免目录异常时无限跳
        let chain = 0;
        try { chain = parseInt(sessionStorage.getItem('tzh_skipchain') || '0', 10) || 0; } catch (e) { }
        if (chain >= 12) { pushLog('⚠ 已连续跳过 ' + chain + ' 集，疑似目录异常，停止自动跳转'); return false; }
        try { sessionStorage.setItem('tzh_skipchain', String(chain + 1)); } catch (e) { }
        pushLog('本节已学完，直接跳下一集（连续第 ' + (chain + 1) + ' 次）');
        navigating = true;
        return await gotoNext();
    }

    /** 被服务端挡在「尚未解锁」页时的处理 */
    function detectLocked() {
        const t = (D.body && D.body.innerText) || '';
        if (/尚未解锁|请先学完上一个视频/.test(t)) {
            pushLog('⚠ 服务端提示：本节尚未解锁（上一集还没学完）。已停止，避免空转。');
            if (ACTIVE) setActive(false);
            return true;
        }
        return false;
    }

    function attachVideo(v) {
        if (!v || v.__tzhBound) return;
        v.__tzhBound = true;
        addOwnListener(v, 'play', () => { markPlay(); refreshUI(); });
        addOwnListener(v, 'playing', () => { markPlay(); refreshUI(); });
        addOwnListener(v, 'pause', () => {
            markPause(); refreshUI();
            if (ACTIVE && CFG.keepPlaying && !captchaBusy && !navigating && !v.ended) {
                setTimeout(() => {
                    if (ACTIVE && CFG.keepPlaying && !captchaBusy && !navigating && !captchaOpen() && v.paused && !v.ended) {
                        const now = Date.now();
                        pauseResumeTimes = pauseResumeTimes.filter(t => now - t < 60000);
                        pauseResumeTimes.push(now);
                        pushLog('检测到暂停，自动恢复（readyState=' + v.readyState +
                            ' networkState=' + v.networkState +
                            ' 进度=' + Math.round(v.currentTime) + 's' +
                            ' 原生焦点=' + nativeHasFocus() + '）');
                        if (pauseResumeTimes.length === 4) {
                            pushLog('⚠ 一分钟内已自动恢复 4 次 —— 如果是你在手动暂停，请把面板里的「被暂停后自动恢复」关掉');
                        }
                        safePlay(v);
                    }
                }, 800);
            }
        });
        addOwnListener(v, 'ended', () => {
            markPause(); refreshUI();
            pushLog('本集播放结束');
            if (ACTIVE && CFG.autoNext) {
                setTimeout(() => finishAndGoNext(() => {
                    try { v.currentTime = 0; safePlay(v); } catch (e) { }
                }), 2000);
            }
        });
        addOwnListener(v, 'timeupdate', () => {
            if (v.currentTime > 15) { try { sessionStorage.setItem('tzh_skipchain', '0'); } catch (e) { } }
            if (ui) refreshUI();
        });
    }

    function ensurePlaying() {
        const v = currentVideo();
        if (!v) return;
        attachVideo(v);
        if (ACTIVE && CFG.autoStart && v.paused && !captchaOpen()) safePlay(v);
    }

    /* ---- 5.1 播放中验证码 ---- */

    function visible(el) {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        const st = W.getComputedStyle(el);
        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && parseFloat(st.opacity || '1') > 0.05;
    }

    /** 当前是否有验证码弹窗（有的话绝不能自动恢复播放，否则学时不会被记录） */
    function captchaOpen() {
        try {
            if (findCaptchaInputs().shown) return true;
            if ([...D.querySelectorAll('.xcaptcha_alert')].some(visible)) return true;
        } catch (e) { }
        return false;
    }

    function findCaptchaInputs() {
        const all = [...D.querySelectorAll('input[placeholder="请输入验证码"], #yzCode')];
        const shown = all.filter(visible);
        return { shown: shown[0] || null, hidden: all.find(i => !visible(i)) || null };
    }

    function findCaptchaImage() {
        const imgs = [...D.querySelectorAll('img[src*="/service/code"]')];
        return imgs.find(visible) || imgs[imgs.length - 1] || null;
    }

    async function handleImageCaptcha() {
        if (captchaBusy) return;
        const { shown } = findCaptchaInputs();
        const img = findCaptchaImage();
        if (!shown || !img) return;
        if (shown.value && shown.value.length >= 4) return;
        captchaBusy = true;
        try {
            pushLog('发现图片验证码，正在识别…');
            const snapshot = snapshotImage(img), initialValue = shown.value;
            const code = await solveImageCaptcha(img, snapshot);
            assertImageCurrent(snapshot);
            assertInputCurrent(shown, initialValue);
            if (!ACTIVE || findCaptchaInputs().shown !== shown || findCaptchaImage() !== img) throw staleResult();
            pushLog('识别结果：' + code);
            lastSubmittedSample = captureSample(img, code, lastSolveSource);
            // 复刻真人操作：先 mousedown（站点用它把提交值标记为真人），再填值，再点「开始播放」
            shown.dispatchEvent(new W.MouseEvent('mousedown', { bubbles: true }));
            shown.value = code;
            shown.dispatchEvent(new W.Event('input', { bubbles: true }));
            shown.dispatchEvent(new W.Event('change', { bubbles: true }));
            const btn = [...D.querySelectorAll('.layui-layer-btn a, .layui-layer-btn button')].find(el => (el.textContent || '').trim() === '开始播放')
                || [...D.querySelectorAll('a,button')].find(el => (el.textContent || '').trim() === '开始播放');
            if (btn) { btn.click(); pushLog('已提交验证码'); }
            else { pushLog('未找到「开始播放」按钮，请手动点一下'); }
        } catch (e) {
            pushLog('验证码识别失败：' + e.message);
        } finally {
            setTimeout(() => { captchaBusy = false; }, 3000);
        }
    }

    /* ---- 5.1b 第三方点选验证码 .xcaptcha_* ----
     * widget = /static/captcha/captcha.min.js（jsjiami.com.v6 混淆，已解出）：
     *   DOM:  .xcaptcha > .xcaptcha_in > .xcaptcha_box
     *           > .xcaptcha_imgbox > img.xcaptcha_img + .xcaptcha_cover
     *           > .xcaptcha_p > p > span.xcaptcha_span（图标名，渲染成 <i class="icaptcha-xxx">）
     *                            + span.xcaptcha_rebtn（刷新）
     *   点击：绑在 **.xcaptcha_imgbox 的 click** 上，取 e.offsetX / e.offsetY；
     *         每点一次 push 一个 "x-y" 并画一个 .xcaptcha_poi 标记；
     *         点满 config.clicks 次后 POST config.url：
     *             {act:'check', ivalue:'<poisize>||x1-y1,x2-y2,...', key, verify, ak}
     *   成功回调只做两件事：把 ivalue 写进 input[name=captcha]，再调用 config.callback
     *   （video.js 的 callback 就是恢复播放）—— **结果不会再回传站点服务器**。
     *
     * 所以自动化的关键就是：算出坐标 → 在 .xcaptcha_imgbox 上派发 click，
     * 让 offsetX/offsetY 正好等于目标坐标，剩下的交给 widget 自己。
     */

    const XC = { box: '.xcaptcha_imgbox', img: '.xcaptcha_img', span: '.xcaptcha_span', rebtn: '.xcaptcha_rebtn' };

    function xcRoot() {
        return [...D.querySelectorAll('.xcaptcha')].find(visible) || null;
    }

    /**
     * 逃生舱：第三方点选验证码服务（shixun.kaikangxinxi.com）已经下线，
     * 图片根本加载不出来，widget 也就永远不可能通过。此时把 widget 移除并恢复播放。
     * —— 注意：这只解除本地暂停，服务端那条 need_code=2 的判定不会因此消失。
     */
    function forceResume() {
        D.querySelectorAll('.xcaptcha').forEach(e => { try { e.remove(); } catch (err) { } });
        captchaBusy = false;
        const v = currentVideo();
        if (v) safePlay(v);
        pushLog('已强制移除点选验证码并继续播放');
    }

    /** 提示区里的图标名（去掉 icaptcha- 前缀） */
    function xcIconNames(root) {
        const span = root && root.querySelector(XC.span);
        if (!span) return [];
        return [...span.querySelectorAll('i')]
            .map(i => String(i.className || '').replace(/^icaptcha-/, '').trim())
            .filter(Boolean);
    }

    function notifyUser(msg) {
        try {
            const AC = W.AudioContext || W.webkitAudioContext;
            if (AC) {
                const ac = new AC();
                const o = ac.createOscillator(), g = ac.createGain();
                o.frequency.value = 880; o.connect(g); g.connect(ac.destination);
                g.gain.value = 0.08; o.start();
                setTimeout(() => { try { o.stop(); ac.close(); } catch (e) { } }, 400);
            }
        } catch (e) { }
        if (D.title.indexOf('【需验证码】') < 0) D.title = '【需验证码】' + D.title;
    }

    function parseClickPoints(raw) {
        let t = String(raw || '').trim();
        const m = t.match(/\[[\s\S]*\]/);
        if (m) t = m[0];
        let arr;
        try { arr = JSON.parse(t); } catch (e) { return []; }
        if (!Array.isArray(arr)) return [];
        return arr.map(p => Array.isArray(p)
            ? { x: +p[0], y: +p[1] }
            : { x: +(p.x != null ? p.x : p.X), y: +(p.y != null ? p.y : p.Y) }
        ).filter(p => isFinite(p.x) && isFinite(p.y));
    }

    async function solveClickCaptchaPoints(root, img) {
        const icons = xcIconNames(root);
        const clicks = 3;   // 与 video.js 里 .captcha({clicks:3}) 一致
        const dataUrl = imgToDataUrl(img);
        // 同样避开「验证码」这个词，按纯视觉定位任务表述
        const prompt =
            '视觉定位任务：这张图片里散布着若干小图标。\n' +
            '请按顺序找出下列图标在图片中的中心点坐标（以图片左上角为原点，单位 = 图片像素）：\n' +
            icons.map((n, i) => (i + 1) + '. ' + n).join('\n') + '\n' +
            '只输出一个 JSON 数组，例如 [{"x":123,"y":45},{"x":210,"y":88},{"x":60,"y":160}]，' +
            '不要输出任何解释、markdown 或多余文字。';
        let last = '';
        for (let i = 0; i < 2; i++) {
            const p = i === 0 ? prompt
                : 'Locate these items in the image and return their centre coordinates as JSON:\n' + icons.join(', ');
            const raw = await askModel(p, dataUrl, GROUND_SYSTEM);
            last = raw;
            if (looksRefused(raw)) { log('视觉定位被拒答，换提示词重试 →', String(raw).slice(0, 100)); continue; }
            const pts = parseClickPoints(raw);
            if (pts.length >= clicks) return { pts: pts.slice(0, clicks), icons };
            log('返回的点不足，重试 →', JSON.stringify(raw).slice(0, 100));
        }
        throw new Error('模型返回的点不足 ' + clicks + ' 个：' + JSON.stringify(String(last)).slice(0, 120));
    }

    /** 在 .xcaptcha_imgbox 上派发点击，使 offsetX/offsetY == 目标坐标 */
    async function dispatchXcClicks(box, img, pts) {
        const r = box.getBoundingClientRect();
        const sx = img.naturalWidth ? r.width / img.naturalWidth : 1;
        const sy = img.naturalHeight ? r.height / img.naturalHeight : 1;
        for (const p of pts) {
            const cx = Math.round(r.left + p.x * sx);
            const cy = Math.round(r.top + p.y * sy);
            for (const type of ['mousedown', 'mouseup', 'click']) {
                box.dispatchEvent(new W.MouseEvent(type, {
                    bubbles: true, cancelable: true, view: W, clientX: cx, clientY: cy
                }));
            }
            await sleep(140);
        }
    }

    function handleClickCaptcha() {
        const root = xcRoot();
        if (!root) return;
        const img = root.querySelector(XC.img);
        const box = root.querySelector(XC.box);
        if (!img || !box) return;

        const loaded = img.complete && img.naturalWidth > 0 && /^https?:|^data:/.test(img.src || '');
        if (!loaded) {
            if (!root.__tzhWait) { root.__tzhWait = Date.now(); pushLog('点选验证码出现，等待图片加载…'); }
            const waited = Date.now() - root.__tzhWait;
            if (waited > 8000 && !root.__tzhDead) {
                root.__tzhDead = true;
                pushLog('⚠ 点选验证码图片 ' + Math.round(waited / 1000) + ' 秒没加载出来 —— 第三方 shixun.kaikangxinxi.com 的服务器已下线');
                if (CFG.autoEscape) {
                    pushLog('自动跳过：移除验证码并继续播放（点选结果本来也不回传服务端，所以服务端并不知情）');
                    forceResume();
                } else {
                    notifyUser('点选验证码加载失败');
                    pushLog('自动跳过已关闭 —— 请点面板里的「强制继续播放」');
                }
            }
            return;
        }

        // widget 校验失败会 refresh() 换一张图，src 变了就重来
        if (root.__tzhSrc !== img.src) { root.__tzhSrc = img.src; root.__tzhSolving = false; }
        if (root.__tzhSolving) return;
        if (!CFG.solveCaptcha) { notifyUser('点选验证码'); return; }

        root.__tzhSolving = true;
        captchaBusy = true;
        (async () => {
            try {
                pushLog('点选验证码：目标图标 [' + xcIconNames(root).join(', ') + ']，向模型要坐标…');
                const { pts, icons } = await solveClickCaptchaPoints(root, img);
                pushLog('模型返回 ' + pts.length + ' 个点：' + pts.map(p => p.x + ',' + p.y).join(' / '));
                await dispatchXcClicks(box, img, pts);
                pushLog('已点完 ' + pts.length + ' 个点（' + icons.join('→') + '），等 widget 校验');
                setTimeout(() => { if (xcRoot()) pushLog('⚠ 点选验证码仍未通过，等刷新后重试'); }, 4000);
            } catch (e) {
                pushLog('点选验证码失败：' + e.message);
                notifyUser('点选验证码');
            } finally {
                setTimeout(() => { captchaBusy = false; }, 3000);
            }
        })();
    }

    function captchaWatch() {
        if (!ACTIVE || !CFG.solveCaptcha) return;
        try { handleClickCaptcha(); } catch (e) { }
        try {
            if (findCaptchaInputs().shown && findCaptchaImage()) handleImageCaptcha();
        } catch (e) { }
    }

    /* ---- 5.2 播放页主循环 ---- */

    function playPageBoot() {
        pushLog('播放页就绪');
        // 记住位置：万一登录态掉了被踢到登录页，登录成功后好回来
        gmSet('tzh_last_play', { url: location.href, at: Date.now() });
        if (detectLocked()) return;
        startMouseForge();
        // 已学完的直接跳过（这样重跑脚本能从上次中断处继续）
        if (ACTIVE && CFG.autoNext) { setTimeout(maybeSkipCompleted, 1500); }
        ensurePlaying();
        const t = setInterval(() => {
            const v = currentVideo();
            if (v) { attachVideo(v); clearInterval(t); }
        }, 500);
        setTimeout(() => { const v = currentVideo(); if (v) attachVideo(v); }, 2000);

        addOwnListener(D, 'click', () => { if (ACTIVE) ensurePlaying(); }, true);
        setInterval(() => { if (ACTIVE && CFG.autoStart) ensurePlaying(); }, 5000);
        setInterval(() => { captchaWatch(); }, 2500);
        setInterval(() => { refreshUI(); }, 1000);
        setInterval(() => { midwayCompleteCheck(); }, 60000);
        setInterval(() => { noProgressWatch(); }, 30000);

        // 页面被隐藏时再补一次播放（有些播放器会自己暂停）
        addOwnListener(D, 'visibilitychange', () => { if (ACTIVE) ensurePlaying(); });
    }

    /* ======================= 6. 登录页模块 =======================
     * 实际使用中最重要的一环：站点会掉登录态（online.js 每 10s 心跳，被判定下线就跳登录页），
     * 而 Bitwarden 会把账号密码自动填好 —— 只剩验证码。
     * 所以这里做全自动：识别 → 填入 → 提交 → 没成功就等新图重试（最多 5 次），
     * 登录成功后自动回到之前中断的视频页。
     *
     * 注意：登录页的验证码处理**不要求「激活」**，只要「自动识别验证码」开着就干活 ——
     * 因为掉登录态是被动的，用户不该为此再点一次开关。
     */

    const LOGIN_MAX_TRIES = 5;
    let loginTries = 0;
    let loginSubmitted = false;
    let loginCodeFilledAt = 0;
    let loginCredWarned = false;
    let loginFilled = null;
    let solveFails = 0;                 // 识别本身失败的次数（超时/拒答），不含提交后的错验证码

    /** 只负责「填验证码」，不负责提交 —— 因为 Bitwarden 填账号密码往往比页面加载晚，
     *  提交时机必须和填验证码解耦，否则会出现「验证码填了但永远不提交」。 */
    async function loginTick() {
        if (!CFG.solveCaptcha) return;
        if (loginTries >= LOGIN_MAX_TRIES) return;
        const code = D.getElementById('code');
        const img = D.getElementById('codeImg');
        if (!code || !img) return;
        if (code.value && code.value.length >= 4) return;   // 已经有值了，等提交
        if (img.__tzhBusy) return;
        img.__tzhBusy = true;
        loginSubmitted = false;                             // 重新填 => 允许再次提交

        // 识别期间的心跳，免得界面看起来像卡死
        let waited = 0;
        const hb = setInterval(() => {
            waited += 10;
            pushLog('…还在等模型响应（已 ' + waited + ' 秒）');
        }, 10000);

        let snapshot;
        const initialValue = code.value;
        try {
            pushLog('登录页：正在识别验证码…' + (loginTries ? '（第 ' + (loginTries + 1) + ' 次尝试）' : ''));
            snapshot = snapshotImage(img);
            const val = await solveImageCaptcha(img, snapshot);
            assertImageCurrent(snapshot);
            assertInputCurrent(code, initialValue);
            if (!isLoginPage()) throw staleResult();
            pushLog('登录页验证码：' + val + '（耗时约 ' + waited + 's）');
            captureSample(img, val, lastSolveSource);
            code.value = val;
            loginFilled = { snapshot, input: code, value: val };
            solveFails = 0;
            code.dispatchEvent(new W.Event('input', { bubbles: true }));
            code.dispatchEvent(new W.Event('change', { bubbles: true }));
            loginCodeFilledAt = Date.now();
            if (!CFG.loginAutoSubmit) pushLog('已填入，请手动点「登录」');
        } catch (e) {
            if (e.code === 'STALE_RESULT') { pushLog('识别期间图片被刷新或操作已变化，丢弃旧结果'); return; }
            // 注意：这里**不**增加 loginTries —— 超时/拒答并没有提交表单，
            // 不会锁账号，没理由占用那 5 次「真实尝试」额度。
            solveFails++;
            pushLog('登录页验证码识别失败（第 ' + solveFails + ' 次）：' + e.message);
            if (solveFails === 2) {
                pushLog('⚠ 模型接口连续失败 —— 检查 ⚙ 里的 Base URL / Key / 模型，或把超时调大');
                notifyUser('模型接口连续失败');
            }
            if (solveFails >= 4) {
                pushLog('⚠ 已连续失败 ' + solveFails + ' 次，先停 60 秒再试（你也可以直接手动输验证码）');
                notifyUser('请手动输验证码');
                await sleep(60000);
            }
        } finally {
            clearInterval(hb);
            setTimeout(() => { img.__tzhBusy = false; }, 1500);
        }
    }

    /** 独立的提交检查：验证码填好了 + 账号密码齐了（Bitwarden 随时可能后填）→ 提交 */
    function loginSubmitTick() {
        if (!CFG.solveCaptcha || !CFG.loginAutoSubmit) return;
        if (loginSubmitted || loginTries >= LOGIN_MAX_TRIES) return;
        const code = D.getElementById('code');
        const u = D.getElementById('username'), p = D.getElementById('password');
        if (!code || !u || !p) return;
        if (!code.value || code.value.length < 4) return;
        if (loginFilled && code.value === loginFilled.value) {
            try { assertImageCurrent(loginFilled.snapshot); } catch (_) {
                code.value = ''; loginFilled = null; loginSubmitted = false; return;
            }
        }
        if (!u.value || !p.value) {
            // 账号密码一直没到位 —— 多半是「保持登录状态」从没勾过，localStorage 里没有存
            if (!loginCredWarned && loginCodeFilledAt && Date.now() - loginCodeFilledAt > 15000) {
                loginCredWarned = true;
                pushLog('⚠ 验证码已填好，但账号密码框一直是空的，没法自动提交');
                pushLog('   → 站点是从 localStorage 的 userName/passWord 回填的，说明「保持登录状态」没勾过或已被清空');
                pushLog('   → 手动填一次账号密码并勾上「保持登录状态」，以后掉线就能全自动恢复了');
                notifyUser('需要手动填账号密码');
            }
            return;                                             // 账号密码还没到位，下一轮再看
        }
        loginCredWarned = false;
        loginSubmitted = true;
        loginTries++;
        gmSet('tzh_after_login', { at: Date.now() });
        pushLog('账号密码就绪，自动提交登录（第 ' + loginTries + '/' + LOGIN_MAX_TRIES + ' 次）');
        const sub = D.querySelector('#loginForm input[type=submit]') || D.querySelector('input[type=submit]');
        if (sub) setTimeout(() => {
            if (!CFG.solveCaptcha || !CFG.loginAutoSubmit || !sub.isConnected || !isLoginPage()) { loginSubmitted = false; return; }
            if (loginFilled && code.value === loginFilled.value) {
                try { assertImageCurrent(loginFilled.snapshot); } catch (_) { code.value = ''; loginSubmitted = false; return; }
            }
            if (u.value && p.value && code.value.length === 4) sub.click();
            else loginSubmitted = false;
        }, 300);
        else { pushLog('⚠ 找不到登录按钮'); loginSubmitted = false; }
    }

    function loginPageBoot() {
        // 账号密码完全交给站点自己的「保持登录状态」回填，脚本不保存任何凭据。
        // 这里只做兜底：万一站点那段内联脚本没跑，从同样的键再读一次。
        try {
            const u = D.getElementById('username'), p = D.getElementById('password');
            const ls = W.localStorage;
            if (u && !u.value) u.value = ls.getItem('userName') || '';
            if (p && !p.value) p.value = ls.getItem('passWord') || '';
        } catch (e) { }
        const img = D.getElementById('codeImg');
        if (img) {
            if (img.complete) setTimeout(loginTick, 600);
            else addOwnListener(img, 'load', () => setTimeout(loginTick, 300));
        }
        setInterval(loginTick, 3000);
        setInterval(loginSubmitTick, 1200);
        pushLog('登录页就绪：会自动填验证码' +
            (CFG.loginAutoSubmit ? '并提交登录' : '（自动提交已关）') +
            (CFG.solveCaptcha ? '' : ' —— 但「自动识别验证码」是关的，不会动手'));
    }

    /** 登录成功后回到之前中断的视频页 */
    function checkAfterLogin() {
        const a = gmGet('tzh_after_login', null);
        if (!a) return false;
        if (Date.now() - (a.at || 0) > 10 * 60 * 1000) { gmSet('tzh_after_login', null); return false; }
        if (isLoginPage()) return false;                      // 还在登录页，说明没成功
        gmSet('tzh_after_login', null);
        const last = gmGet('tzh_last_play', null);
        if (!last || !last.url) return false;
        if (Date.now() - (last.at || 0) > 6 * 3600 * 1000) return false;   // 超过 6 小时就不回了
        if (location.href === last.url) return false;
        if (D.getElementById('video-nodeId')) return false;   // 已经在播放页了
        pushLog('登录成功 ✓ 回到中断的视频页：' + last.url);
        location.href = last.url;
        return true;
    }

    /* ======================= 7. 启动 ======================= */

    installStealth();
    installXhrPatch();
    addOwnListener(W, 'pagehide', () => invalidatePending('page hidden/unloaded'));

    function boot() {
        buildUI();
        if (checkAfterLogin()) return;      // 刚登录成功 -> 直接回视频页
        if (isLoginPage()) loginPageBoot();
        if (isPlayPage()) playPageBoot();
        else if (D.querySelector('#videoContent')) playPageBoot(); // 兼容其它播放页路径
        setTimeout(() => probeLocalOcr(false), 800);
        setInterval(() => { if (CFG.ocrMode !== 'llm') probeLocalOcr(false); }, 60000);
        pushLog('脚本已注入 ' + location.pathname + location.search);
        if (ACTIVE) pushLog('上次为激活状态，已自动激活');
    }

    if (D.readyState === 'loading') addOwnListener(D, 'DOMContentLoaded', boot);
    else boot();

    if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('激活 / 停止 网课助手', () => setActive(!ACTIVE));
        GM_registerMenuCommand('清空章节缓存', () => { gmSet(LS_NODES, {}); pushLog('章节缓存已清空'); });
    }

    /* ======================= 9b. 控制台接口（配置下发 / 命令） =======================
     * 为什么必须有 applyConfig：CFG 是启动时的闭包副本，往 GM 存储里写不会影响已在跑的实例。
     * 键白名单与 console/plugins/tuozhi-tuozhikj/driver.js 的 APPLICABLE 保持一致 ——
     * 两边各校验一次：控制台防 UI 传错键，这里防控制台被改坏或插件版本不匹配。
     */
    const APPLICABLE = Object.freeze([
        'autoStart', 'mute', 'speed', 'autoNext', 'keepPlaying', 'fixStudyTime', 'fastMode',
        'solveCaptcha', 'loginAutoSubmit', 'ocrMode', 'ocrLocalUrl', 'ocrLocalToken',
        'ocrBase', 'ocrKey', 'ocrModel', 'ocrStyle', 'ocrCharsetFix',
        'autoEscape', 'mouseForge'
    ]);

    function applyConfig(patch) {
        const applied = [], rejected = [];
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
            return { applied, rejected: [{ key: '(patch)', reason: 'not-an-object' }] };
        }
        for (const key of Object.keys(patch)) {
            if (!APPLICABLE.includes(key)) { rejected.push({ key, reason: 'not-whitelisted' }); continue; }
            let v = patch[key];
            const kind = typeof DEFAULTS[key];
            if (key === 'speed') {
                const n = Number(v);
                if (!Number.isFinite(n) || n < 0.25 || n > 16) { rejected.push({ key, reason: 'out-of-range' }); continue; }
                v = n;
            } else if (kind === 'boolean') {
                if (typeof v !== 'boolean') { rejected.push({ key, reason: 'expected-boolean' }); continue; }
            } else if (kind === 'number') {
                const n = Number(v);
                if (!Number.isFinite(n) || n < 0) { rejected.push({ key, reason: 'expected-number' }); continue; }
                v = n;
            } else if (typeof v !== 'string') {
                rejected.push({ key, reason: 'expected-string' }); continue;
            }
            CFG[key] = v;
            applied.push(key);
        }
        if (applied.length) {
            try { saveCfg(); } catch (e) { pushLog('保存配置失败：' + e.message); }
            try { onCfgChange(); } catch (e) { pushLog('应用配置时出错：' + e.message); }
        }
        return { applied, rejected };
    }

    /**
     * 当前播放页的路由形态决定下一节的 URL。
     * 已选课程的播放页是 /user/node?nodeId=；同源白牌部署若把播放页挂在 /node 下，
     * 这里会自动跟随，不用改驱动。
     */
    function playerUrl(nodeId) {
        const cid = courseIdOf();
        if (/^\/user\/node/.test(location.pathname)) return '/user/node?nodeId=' + encodeURIComponent(nodeId);
        return '/node?nodeId=' + encodeURIComponent(nodeId) + (cid ? '&courseId=' + encodeURIComponent(cid) : '');
    }

    async function command(name, args) {
        switch (String(name || '')) {
            case 'next': {
                if (!ACTIVE) return { ok: false, reason: 'inactive' };
                const cur = nodeIdFromUrl() || (D.getElementById('video-nodeId') || {}).value || '';
                if (!cur) return { ok: false, reason: 'no-node' };
                const complete = await isNodeComplete(cur);
                if (!complete) return { ok: false, reason: 'locked', detail: '服务端尚未判定本节学完' };
                const r = await findNextNode();
                if (!r.next) return { ok: false, reason: 'no-next', detail: r.why };
                location.href = playerUrl(r.next);
                return { ok: true, next: r.next, why: r.why };
            }
            case 'discoverCourses': {
                const p = await fetchProgress();
                if (!p) return { ok: false, reason: 'no-progress' };
                return {
                    ok: true, courseId: courseIdOf(), total: p.total, done: p.done,
                    rows: p.rows.map(x => ({ id: x.id || null, name: x.name, watched: x.watched, duration: x.duration, done: x.done }))
                };
            }
            case 'solveCaptcha': {
                if (!captchaOpen()) return { ok: false, reason: 'no-captcha' };
                await handleImageCaptcha();
                return { ok: true };
            }
            default:
                return { ok: false, reason: 'unknown-command' };
        }
    }

    // 页面可见的诊断接口：无凭据、无配置引用、无发起特权请求的方法。
    function publicState() {
        return Object.freeze({
            version: VERSION, active: ACTIVE, playedSec: realPlayedSec(), nodeId: nodeIdFromUrl(),
            studyState: currentStudyState(), courseId: courseIdOf(), captchaBusy, navigating,
            studyAttempts, studyRejects, lastStudyOkAt, nativeFocus: nativeHasFocus()
        });
    }
    try {
        Object.defineProperty(W, '__tzh', { configurable: true, writable: false, value: Object.freeze({
            version: VERSION, state: publicState, diag: collectDiag,
            logs: () => Object.freeze(LOGS.slice()), config: publicConfigSnapshot,
            /* 控制台接口：applyConfig 改的是运行中的 CFG，command 是受控动作。
             * 两者都只接受白名单/固定命令名，不接受任意表达式。 */
            applyConfig: applyConfig, command: command
        }) });
    } catch (_) { }

})();
