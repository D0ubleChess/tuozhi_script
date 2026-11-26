/**
 * 拓知课堂 —— __cph 契约适配层。
 *
 * 分工：engine.js 是本平台的全部实事（由构建从既有用户脚本生成），
 * 本文件不做任何站点判定，只把引擎暴露的 window.__tzh 翻译成控制台认识的 __cph。
 * 好处是引擎可以继续被 Tampermonkey 单测覆盖（test/e2e.js 那 88 条断言），
 * 而契约演进只动这一个小文件。
 *
 * 注入时机：document-start，先 engine 后本文件。引擎可能晚于本文件就绪，故所有读取都带兜底。
 */
(function (W) {
    'use strict';

    const API_VERSION = 1;

    /* 身份由注入方（injector.js）在 __cphPlugin 里给出。
     * 同一份驱动会被多个租户插件通过 extends 共用，写死 id 会让子插件在事件与日志里冒充父插件。
     * 取不到时才回退到父插件 id（例如 Tampermonkey 单跑本文件）。 */
    const META = (W.__cphPlugin && typeof W.__cphPlugin.id === 'string')
        ? W.__cphPlugin
        : { id: 'tuozhi-tuozhikj', version: '1.0.0' };
    const ID = META.id;
    const VERSION = META.version;

    /* 与 manifest.json 的 toggles 一一对应。控制台侧校验过一道，这里再校验一次 ——
     * 两道都要有：控制台防 UI 传错键，这里防控制台被改坏或版本不匹配。 */
    const APPLICABLE = new Set([
        'autoStart', 'mute', 'speed', 'autoNext', 'keepPlaying', 'fixStudyTime', 'fastMode',
        'solveCaptcha', 'loginAutoSubmit', 'ocrMode', 'ocrLocalUrl', 'ocrLocalToken',
        'ocrBase', 'ocrKey', 'ocrModel', 'ocrStyle', 'ocrCharsetFix',
        'autoEscape', 'mouseForge'
    ]);

    const POLL_MS = 1000;

    const engine = () => (W.__tzh && typeof W.__tzh.state === 'function') ? W.__tzh : null;
    const host = () => (W.__cphHost && typeof W.__cphHost.emit === 'function') ? W.__cphHost : null;

    function emit(payload) {
        const h = host();
        if (!h) return;
        try { h.emit(payload); } catch (_) { /* 宿主断开不影响页面 */ }
    }

    /* ---------------- 读取 ---------------- */

    function video() {
        try { return document.querySelector('video'); } catch (_) { return null; }
    }

    function navTitle() {
        try {
            const on = document.querySelector('.detmain-navs .on');
            const t = on && on.textContent ? on.textContent.trim() : '';
            return t || null;
        } catch (_) { return null; }
    }

    function navPosition() {
        try {
            const list = document.querySelectorAll('.detmain-navs .detmain-nav, .detmain-navs li');
            if (!list || !list.length) return { index: null, total: null };
            let idx = null;
            for (let i = 0; i < list.length; i++) {
                if (list[i].classList && list[i].classList.contains('on')) { idx = i; break; }
            }
            return { index: idx === null ? null : idx + 1, total: list.length };
        } catch (_) { return { index: null, total: null }; }
    }

    function getState() {
        const e = engine();
        const s = e ? (function () { try { return e.state(); } catch (_) { return null; } })() : null;
        const v = video();

        // 无引擎或引擎未就绪：返回形状完整的空态，不让调用方处理 undefined
        if (!s) {
            return {
                loggedIn: null, playing: false, speed: 1,
                course: null, lesson: null, progress: null,
                captcha: null,
                stats: { attempts: 0, rejects: 0, lastOkAgoSec: null },
                engineReady: false
            };
        }

        const nodeId = s.nodeId == null ? null : String(s.nodeId);
        const courseId = s.courseId == null ? null : String(s.courseId);
        const pos = navPosition();
        const watchedSec = typeof s.playedSec === 'number' ? Math.round(s.playedSec) : null;
        const totalSec = (v && isFinite(v.duration) && v.duration > 0) ? Math.round(v.duration) : null;

        return {
            // 该平台没有独立的「已登录」信号：能解析出 nodeId 说明已过登录墙且拿到了章节上下文。
            // null 表示判断不了，不要当成 false。
            loggedIn: nodeId ? true : null,
            playing: !!(v && !v.paused && !v.ended),
            speed: (v && isFinite(v.playbackRate)) ? v.playbackRate : 1,
            course: courseId ? { id: courseId, title: null } : null,
            lesson: nodeId ? { id: nodeId, title: navTitle(), index: pos.index, total: pos.total } : null,
            progress: (watchedSec === null) ? null : {
                watchedSec: watchedSec,
                totalSec: totalSec,
                percent: (totalSec ? Math.round((watchedSec / totalSec) * 1000) / 10 : null),
                serverAckAt: (typeof s.lastStudyOkAt === 'number' && s.lastStudyOkAt > 0) ? s.lastStudyOkAt : null
            },
            captcha: s.captchaBusy ? { kind: 'image', busy: true, lastResult: null } : null,
            stats: {
                attempts: typeof s.studyAttempts === 'number' ? s.studyAttempts : 0,
                rejects: typeof s.studyRejects === 'number' ? s.studyRejects : 0,
                lastOkAgoSec: (typeof s.lastStudyOkAt === 'number' && s.lastStudyOkAt > 0)
                    ? Math.round((Date.now() - s.lastStudyOkAt) / 1000) : null
            },
            engineReady: true,
            studyState: s.studyState == null ? null : s.studyState,
            active: !!s.active
        };
    }

    /* ---------------- 写入 ---------------- */

    /**
     * 引擎必须自己提供 applyConfig —— 配置是启动时的闭包副本，只往存储里写不会影响正在跑的实例。
     * 引擎没有该钩子时如实报告，让界面显示「需升级驱动」，而不是假装成功。
     */
    function applyConfig(patch) {
        const e = engine();
        const keys = (patch && typeof patch === 'object') ? Object.keys(patch) : [];
        const applied = [];
        const rejected = [];

        for (const k of keys) {
            if (!APPLICABLE.has(k)) { rejected.push({ key: k, reason: 'not-whitelisted' }); continue; }
            if (typeof e?.applyConfig !== 'function') { rejected.push({ key: k, reason: 'engine-has-no-applyConfig' }); continue; }
            try {
                const r = e.applyConfig({ [k]: patch[k] });
                const ok = r && (r.applied ? r.applied.includes(k) : r.ok !== false);
                if (ok) applied.push(k); else rejected.push({ key: k, reason: (r && r.reason) || 'rejected-by-engine' });
            } catch (err) {
                rejected.push({ key: k, reason: 'threw: ' + (err && err.message ? err.message : 'unknown') });
            }
        }
        return { applied: applied, rejected: rejected };
    }

    /* ---------------- 命令 ---------------- */

    const UNSUPPORTED = reason => Promise.resolve({ ok: false, reason: reason || 'unsupported' });

    async function command(name, args) {
        const e = engine();
        const v = video();
        switch (name) {
            case 'play':
                if (!v) return { ok: false, reason: 'no-video' };
                try { await v.play(); return { ok: true }; } catch (err) { return { ok: false, reason: 'play-rejected: ' + err.message }; }
            case 'pause':
                if (!v) return { ok: false, reason: 'no-video' };
                v.pause(); return { ok: true };
            case 'next':
                // 平台串行解锁：能否跳由引擎判断，控制台不自己拼 URL
                if (!e || typeof e.command !== 'function') return UNSUPPORTED('engine-has-no-command');
                return e.command('next', args);
            case 'refresh':
                return { ok: true, state: getState() };
            case 'discoverCourses':
                if (!e || typeof e.command !== 'function') return UNSUPPORTED('engine-has-no-command');
                return e.command('discoverCourses', args);
            case 'solveCaptcha':
                if (!e || typeof e.command !== 'function') return UNSUPPORTED('engine-has-no-command');
                return e.command('solveCaptcha', args);
            default:
                return { ok: false, reason: 'unknown-command' };
        }
    }

    /* ---------------- 事件推送 ----------------
     * 引擎目前是只读轮询面（state/diag/logs/config），没有推送钩子，
     * 所以这里按 POLL_MS 采样并做差量。引擎后续若提供订阅，这里换成订阅即可，
     * 契约不变。差量的目的是避免看板每秒被同一份数据刷一次。
     */

    let last = null;

    function sample() {
        const s = getState();
        if (!last) { emit({ type: 'status', loggedIn: s.loggedIn, playing: s.playing, speed: s.speed }); last = s; return; }

        if (s.loggedIn !== last.loggedIn || s.playing !== last.playing || s.speed !== last.speed) {
            emit({ type: 'status', loggedIn: s.loggedIn, playing: s.playing, speed: s.speed });
        }

        const a = last.lesson, b = s.lesson;
        if ((a && a.id) !== (b && b.id) || (a && a.title) !== (b && b.title)) {
            if (b) emit({ type: 'lesson', course: s.course, lesson: b });
        }

        const pa = last.progress, pb = s.progress;
        if (pb && pb.totalSec && pb.watchedSec !== null) {
            const moved = !pa || pa.watchedSec === null || Math.abs(pb.watchedSec - pa.watchedSec) >= 1;
            if (moved && s.course && s.lesson) {
                emit({
                    type: 'progress',
                    courseId: s.course.id, lessonId: s.lesson.id,
                    watchedSec: pb.watchedSec, totalSec: pb.totalSec, percent: pb.percent
                });
            }
        }

        const ca = last.captcha, cb = s.captcha;
        if (!!ca !== !!cb) {
            emit({ type: 'captcha', kind: 'image', solved: null, attempts: s.stats.attempts });
        }

        if (s.stats.rejects > last.stats.rejects) {
            emit({ type: 'error', code: 'study-rejected', message: '学时上报被服务端拒绝', recoverable: true });
        }

        last = s;
    }

    /* ---------------- 装配 ---------------- */

    const api = {
        apiVersion: API_VERSION,
        id: ID,
        version: VERSION,
        getState: getState,
        applyConfig: applyConfig,
        command: command,
        /** 契约之外的诊断入口，仅供 --debug-plugin 使用。 */
        _debug: function () {
            const e = engine();
            return {
                engineReady: !!e,
                engineVersion: e ? e.version : null,
                hasApplyConfig: !!(e && typeof e.applyConfig === 'function'),
                hasCommand: !!(e && typeof e.command === 'function'),
                hostConnected: !!host()
            };
        }
    };

    try {
        Object.defineProperty(W, '__cph', { configurable: false, writable: false, value: Object.freeze(api) });
    } catch (_) {
        W.__cph = Object.freeze(api);
    }

    const timer = setInterval(() => { try { sample(); } catch (_) { /* 采样失败不拖死页面 */ } }, POLL_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();

    emit({ type: 'log', level: 'info', message: ID + '@' + VERSION + ' 已注入' });

})(typeof window !== 'undefined' ? window : this);
