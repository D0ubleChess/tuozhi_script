/**
 * 海旗课堂 —— __cph 契约适配层（独立前端，Vue 3 SPA）。
 *
 * 与拓知/星瀚/岭南那套 jQuery 服务端渲染不同源，所以本文件是手写驱动，不继承任何插件。
 *
 * 站点事实（2026-12 逆向，详见 docs/PLATFORM-HAIQI.md）：
 *   - 播放页 /student/course-study?id=<courseId>；URL 不随切换章节变化。
 *   - 章节接口 GET /api/user/yee_node_select?courseId&schoolId&studentId，
 *     返回章 → children 的树；扁平后的顺序与页面 .section-item 的 DOM 顺序一致。
 *   - 鉴权头是 Authorization: <localStorage.student_token 原值>（没有 Bearer 前缀）。
 *   - 原生 <video class="video-player">；站点自己负责 study_session_start / heartbeat / end。
 *   - 播放器强制 1x（ratechange 会被重置），禁止拖拽（timeupdate 回拉），所以不提供倍速。
 *   - 站点没有自动下一节，需要驱动点击下一个 .section-item。
 *
 * 本驱动只做三件事：把页面状态翻译成 __cph、按配置自动播放/切节、提供课程发现。
 * 不读取、不伪造、不重放任何学时上报请求 —— 上报完全由站点自己的播放器完成。
 */
(function (W) {
    'use strict';

    const API_VERSION = 1;
    const META = (W.__cphPlugin && typeof W.__cphPlugin.id === 'string')
        ? W.__cphPlugin
        : { id: 'haiqi-course', version: '1.0.0' };
    const ID = META.id;
    const VERSION = META.version;

    /* 与 manifest.json 的 toggles 一一对应；控制台侧校验过一道，这里再校验一次。 */
    const APPLICABLE = new Set([
        'autoStart', 'mute', 'autoNext', 'skipCompleted', 'keepPlaying', 'nextDelay'
    ]);
    const DEFAULT_CFG = {
        autoStart: true,
        mute: true,
        autoNext: true,
        skipCompleted: true,
        keepPlaying: true,
        nextDelay: 2
    };

    const POLL_MS = 1000;
    const CATALOG_TTL_MS = 5 * 60 * 1000;
    const PROGRESS_TTL_MS = 60 * 1000;
    const CATALOG_RETRY_MS = 15 * 1000;
    const TITLE_RETRY_MS = 30 * 1000;
    const API_TIMEOUT_MS = 8000;

    const CFG = Object.assign({}, DEFAULT_CFG, readStore());

    function readStore() {
        const raw = (W.__cphStore && typeof W.__cphStore === 'object') ? W.__cphStore : {};
        const out = {};
        for (const key of APPLICABLE) {
            if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
            const value = raw[key];
            if (key === 'nextDelay') {
                const n = Number(value);
                if (isFinite(n) && n >= 0.5 && n <= 10) out[key] = n;
            } else if (typeof DEFAULT_CFG[key] === 'boolean' && typeof value === 'boolean') {
                out[key] = value;
            }
        }
        return out;
    }

    function emit(payload) {
        const host = W.__cphHost;
        if (!host || typeof host.emit !== 'function') return;
        try { host.emit(payload); } catch (_) { /* 宿主断开不影响页面 */ }
    }

    function on(target, type, fn) {
        try {
            if (target && typeof target.addEventListener === 'function') target.addEventListener(type, fn, true);
        } catch (_) { /* 页面还没准备好 */ }
    }

    function lsGet(key) {
        try { return W.localStorage ? W.localStorage.getItem(key) : null; } catch (_) { return null; }
    }

    function parseJson(text) {
        if (!text) return null;
        try { return JSON.parse(text); } catch (_) { return null; }
    }

    function userInfo() {
        const raw = parseJson(lsGet('userInfo'));
        if (raw && typeof raw === 'object') return raw;
        return {};
    }

    function accountIds() {
        const u = userInfo();
        const nested = (u && u.data && typeof u.data === 'object') ? u.data : null;
        const source = nested || u || {};
        const school = source.schoolId !== undefined ? source.schoolId
            : (source.school && source.school.id !== undefined ? source.school.id : null);
        const student = source.id !== undefined ? source.id
            : (source.userId !== undefined ? source.userId
                : (source.studentId !== undefined ? source.studentId : null));
        return {
            schoolId: school === null || school === undefined ? null : String(school),
            studentId: student === null || student === undefined ? null : String(student),
            token: lsGet('student_token') || ''
        };
    }

    function currentPath() {
        try { return String((W.location && W.location.pathname) || ''); } catch (_) { return ''; }
    }

    function currentHref() {
        try { return String((W.location && W.location.href) || ''); } catch (_) { return ''; }
    }

    function courseIdFromUrl() {
        if (!/\/student\/course-study/.test(currentPath())) return null;
        try {
            const u = new URL(currentHref());
            const id = u.searchParams.get('id') || u.searchParams.get('courseId');
            return id || null;
        } catch (_) {
            const m = currentHref().match(/[?&](?:id|courseId)=([^&#]+)/);
            return m ? decodeURIComponent(m[1]) : null;
        }
    }

    function apiUrl(pathname, params) {
        const parts = [];
        const source = params || {};
        for (const key of Object.keys(source)) {
            if (source[key] === null || source[key] === undefined || source[key] === '') continue;
            parts.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(source[key])));
        }
        return '/api' + pathname + (parts.length ? '?' + parts.join('&') : '');
    }

    async function apiGet(pathname, params) {
        const ids = accountIds();
        let controller = null;
        let timer = null;
        try {
            if (typeof AbortController === 'function') {
                controller = new AbortController();
                timer = setTimeout(function () { try { controller.abort(); } catch (_) { } }, API_TIMEOUT_MS);
            }
            const headers = {};
            if (ids.token) headers.Authorization = ids.token;
            const res = await W.fetch(apiUrl(pathname, params), {
                method: 'GET',
                credentials: 'include',
                cache: 'no-store',
                headers: headers,
                signal: controller ? controller.signal : undefined
            });
            if (!res || !res.ok) {
                return { ok: false, status: res ? res.status : 0, reason: 'http' };
            }
            const body = await res.json();
            if (!body || Number(body.code) !== 200) {
                return { ok: false, status: body ? body.code : 0, reason: (body && (body.msg || body.message)) || 'api' };
            }
            return { ok: true, data: body.data };
        } catch (e) {
            return { ok: false, status: 0, reason: (e && e.name === 'AbortError') ? 'timeout' : 'network' };
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    /* ---------------- 课程元数据 ---------------- */

    const meta = {
        courseId: null,
        title: null,
        catalog: null,
        catalogAt: 0,
        catalogFailAt: 0,
        catalogLoading: false,
        catalogPromise: null,
        titleLoading: false,
        titleFailAt: 0,
        progress: null,
        progressAt: 0,
        progressLoading: false,
        progressPromise: null
    };

    function flattenCatalog(data) {
        if (!data) return [];
        let chapters = [];
        if (Array.isArray(data)) chapters = data;
        else if (Array.isArray(data.list)) chapters = data.list;
        else if (Array.isArray(data.chapters)) chapters = data.chapters;

        const out = [];
        for (const chapter of chapters) {
            if (!chapter || typeof chapter !== 'object') continue;
            const children = Array.isArray(chapter.children) ? chapter.children
                : (Array.isArray(chapter.nodes) ? chapter.nodes : []);
            for (const node of children) {
                if (!node || node.id === undefined || node.id === null) continue;
                out.push({
                    id: String(node.id),
                    name: String(node.name || ''),
                    chapterId: chapter.id === undefined ? null : String(chapter.id),
                    chapterName: String(chapter.name || ''),
                    video: Number(node.tabVideo) === 1 && Number(node.tabExam) !== 1,
                    exam: Number(node.tabExam) === 1,
                    videoDuration: node.videoDuration === undefined ? null : node.videoDuration,
                    localFile: node.localFile || null
                });
            }
        }
        return out;
    }

    function loadCatalog() {
        if (meta.catalogLoading) return meta.catalogPromise;
        const ids = accountIds();
        const courseId = meta.courseId;
        if (!courseId || !ids.schoolId || !ids.studentId || !ids.token) {
            return Promise.resolve(null);
        }
        meta.catalogLoading = true;
        meta.catalogPromise = (async function () {
            const r = await apiGet('/user/yee_node_select', {
                courseId: courseId,
                schoolId: ids.schoolId,
                studentId: ids.studentId
            });
            if (r.ok) {
                meta.catalog = flattenCatalog(r.data);
                meta.catalogAt = Date.now();
                meta.catalogFailAt = 0;
            } else {
                meta.catalogFailAt = Date.now();
                emit({ type: 'log', level: 'warn', message: '章节接口读取失败：' + (r.reason || r.status) });
            }
        })().finally(function () {
            meta.catalogLoading = false;
        });
        return meta.catalogPromise;
    }

    function loadTitle() {
        if (meta.titleLoading) return;
        const ids = accountIds();
        const courseId = meta.courseId;
        if (!courseId || !ids.schoolId || !ids.studentId || !ids.token) return;
        meta.titleLoading = true;
        (async function () {
            const r = await apiGet('/user/yee_my_course_detail', {
                schoolId: ids.schoolId,
                courseId: courseId,
                studentId: ids.studentId
            });
            if (r.ok && r.data && r.data.course) {
                meta.title = String(r.data.course.name || r.data.course.courseName || '') || null;
                meta.titleFailAt = 0;
            } else {
                meta.titleFailAt = Date.now();
            }
        })().catch(function () { }).finally(function () {
            meta.titleLoading = false;
        });
    }

    function loadProgress() {
        if (meta.progressLoading) return meta.progressPromise;
        const ids = accountIds();
        const courseId = meta.courseId;
        if (!courseId || !ids.schoolId || !ids.studentId || !ids.token) {
            return Promise.resolve(null);
        }
        meta.progressLoading = true;
        meta.progressPromise = (async function () {
            const r = await apiGet('/user/get_study_progress', {
                schoolId: ids.schoolId,
                userId: ids.studentId,
                courseId: courseId
            });
            if (r.ok && r.data && Array.isArray(r.data.nodeProgressList)) {
                const map = {};
                for (const node of r.data.nodeProgressList) {
                    if (!node || node.nodeId === undefined || node.nodeId === null) continue;
                    map[String(node.nodeId)] = {
                        percent: Number(node.progressPercent) || 0,
                        state: node.state,
                        statusText: node.statusText || null,
                        watched: node.watchDuration || null,
                        total: node.videoDuration || null
                    };
                }
                meta.progress = map;
                meta.progressAt = Date.now();
            }
        })().finally(function () {
            meta.progressLoading = false;
        });
        return meta.progressPromise;
    }

    async function ensureCatalog(force) {
        if (!meta.courseId) return null;
        if (!force && meta.catalog && Date.now() - meta.catalogAt < CATALOG_TTL_MS) return meta.catalog;
        await loadCatalog();
        return meta.catalog;
    }

    async function ensureProgress(force) {
        if (!meta.courseId) return null;
        if (!force && meta.progress && Date.now() - meta.progressAt < PROGRESS_TTL_MS) return meta.progress;
        await loadProgress();
        return meta.progress;
    }

    function refreshMeta(force) {
        const courseId = courseIdFromUrl();
        if (courseId !== meta.courseId) {
            meta.courseId = courseId;
            meta.title = null;
            meta.catalog = null;
            meta.catalogAt = 0;
            meta.catalogFailAt = 0;
            meta.progress = null;
            meta.progressAt = 0;
        }
        if (!courseId || !accountIds().token) return;
        const now = Date.now();
        if (!meta.catalog && !meta.catalogLoading && now - meta.catalogFailAt > CATALOG_RETRY_MS) loadCatalog();
        else if (meta.catalog && !meta.catalogLoading && now - meta.catalogAt > CATALOG_TTL_MS) loadCatalog();
        if (!meta.title && !meta.titleLoading && now - meta.titleFailAt > TITLE_RETRY_MS) loadTitle();
        if (force && !meta.catalogLoading) loadCatalog();
    }

    /* ---------------- DOM 读取 ---------------- */

    function domSections() {
        try {
            const list = document.querySelectorAll('.course-chapters .section-item');
            return Array.prototype.slice.call(list || []);
        } catch (_) { return []; }
    }

    function titleOf(el) {
        if (!el) return null;
        try {
            const t = el.querySelector('.section-title');
            if (t && typeof t.textContent === 'string' && t.textContent.trim()) return t.textContent.trim();
            if (typeof el.textContent === 'string' && el.textContent.trim()) return el.textContent.trim().slice(0, 120);
        } catch (_) { }
        return null;
    }

    function activeDomIndex() {
        const sections = domSections();
        for (let i = 0; i < sections.length; i++) {
            try {
                if (sections[i].classList && sections[i].classList.contains('active')) return i;
            } catch (_) { }
        }
        return -1;
    }

    function video() {
        try { return document.querySelector('video.video-player') || document.querySelector('video'); } catch (_) { return null; }
    }

    function currentLesson() {
        const sections = domSections();
        const index = activeDomIndex();
        const catalog = meta.catalog || [];
        const node = (index >= 0 && catalog[index]) ? catalog[index] : null;
        const title = titleOf(index >= 0 ? sections[index] : null) || (node ? node.name : null);
        const videos = catalog.filter(function (n) { return n.video; });
        const videoIndex = node ? videos.findIndex(function (n) { return n.id === node.id; }) : -1;
        return {
            id: node ? node.id : null,
            title: title || null,
            index: videoIndex >= 0 ? videoIndex + 1 : null,
            total: videos.length || null,
            domIndex: index,
            node: node
        };
    }

    function progressOf(v) {
        if (!v) return null;
        const total = isFinite(v.duration) && v.duration > 0 ? Math.round(v.duration) : null;
        const watched = isFinite(v.currentTime) ? Math.round(v.currentTime) : null;
        return {
            watchedSec: watched,
            totalSec: total,
            percent: (total && watched !== null) ? Math.round((watched / total) * 1000) / 10 : null,
            serverAckAt: null
        };
    }

    function loginState() {
        const u = userInfo();
        if (u && (u.id !== undefined && u.id !== null || u.number || u.userId !== undefined)) return true;
        if (lsGet('student_token')) return true;
        if (/\/student\/login/.test(currentPath())) return false;
        return null;
    }

    function getState() {
        const v = video();
        const lesson = currentLesson();
        const courseId = courseIdFromUrl();
        return {
            loggedIn: loginState(),
            playing: !!(v && !v.paused && !v.ended && v.readyState >= 2),
            speed: (v && isFinite(v.playbackRate)) ? v.playbackRate : 1,
            course: courseId ? { id: courseId, title: meta.title } : null,
            lesson: (lesson.title || lesson.id) ? {
                id: lesson.id,
                title: lesson.title,
                index: lesson.index,
                total: lesson.total
            } : null,
            progress: progressOf(v),
            captcha: null,
            stats: { attempts: 0, rejects: 0, lastOkAgoSec: null },
            engineReady: true,
            active: !!(v && !v.paused && !v.ended)
        };
    }

    /* ---------------- 动作 ---------------- */

    function sleep(ms) {
        return new Promise(function (resolve) { setTimeout(resolve, ms); });
    }

    function waitFor(fn, timeoutMs) {
        const started = Date.now();
        return new Promise(function (resolve) {
            function tick() {
                let ok = false;
                try { ok = !!fn(); } catch (_) { }
                if (ok) return resolve(true);
                if (Date.now() - started >= timeoutMs) return resolve(false);
                setTimeout(tick, 150);
            }
            tick();
        });
    }

    async function ensurePlay() {
        const v = video();
        if (!v) return { ok: false, reason: 'no-video' };
        try {
            v.muted = !!CFG.mute;
            await v.play();
            return { ok: true };
        } catch (e) {
            return { ok: false, reason: 'play-rejected', message: String((e && e.message) || e) };
        }
    }

    function isDone(progress) {
        if (!progress) return false;
        return Number(progress.percent) >= 100 || String(progress.state) === '2';
    }

    async function selectNext(options) {
        const catalog = await ensureCatalog(false);
        const sections = domSections();
        const currentIndex = activeDomIndex();
        if (currentIndex < 0) return { ok: false, reason: 'no-active-lesson' };

        let targetIndex = -1;
        if (catalog && catalog.length === sections.length) {
            const currentNode = catalog[currentIndex];
            const videos = [];
            catalog.forEach(function (node, domIndex) {
                if (node.video) videos.push({ node: node, domIndex: domIndex });
            });
            // 当前节点是视频：从它的下一项开始；当前是考试/作业节点：从 DOM 位置之后找第一个视频。
            let startAt = videos.findIndex(function (x) { return currentNode && x.domIndex > currentIndex; });
            if (currentNode && currentNode.video) {
                const currentVideo = videos.findIndex(function (x) { return x.node.id === currentNode.id; });
                startAt = currentVideo >= 0 ? currentVideo + 1 : startAt;
            }
            const progress = CFG.skipCompleted ? await ensureProgress(true) : null;
            for (let i = (startAt >= 0 ? startAt : videos.length); i < videos.length; i++) {
                const candidate = videos[i];
                if (progress && isDone(progress[candidate.node.id])) continue;
                targetIndex = candidate.domIndex;
                break;
            }
        } else {
            /* 接口不可用时退化为 DOM 顺序：跳过标题里明显是考试/作业的项。 */
            for (let i = currentIndex + 1; i < sections.length; i++) {
                const title = titleOf(sections[i]) || '';
                if (/考试|测验|作业|讨论/.test(title)) continue;
                targetIndex = i;
                break;
            }
        }

        if (targetIndex < 0) {
            emit({ type: 'error', code: 'course-complete', message: '没有可播放的后续视频', recoverable: false });
            return { ok: false, reason: 'course-complete' };
        }

        const target = sections[targetIndex];
        if (!target || typeof target.click !== 'function') return { ok: false, reason: 'no-next-lesson' };
        try { target.click(); } catch (e) { return { ok: false, reason: 'click-failed', message: String(e && e.message || e) }; }

        const switched = await waitFor(function () {
            const now = domSections();
            return now[targetIndex] && now[targetIndex].classList && now[targetIndex].classList.contains('active');
        }, 5000);
        if (!switched) return { ok: false, reason: 'switch-timeout' };

        autoStartedFor = null;
        await sleep(300);
        const v = video();
        if (v && CFG.mute) v.muted = true;
        if (v && CFG.autoStart) {
            const played = await ensurePlay();
            if (!played.ok) {
                emit({ type: 'error', code: 'autoplay-blocked', message: '自动播放被浏览器拦截', recoverable: true });
            }
        }
        const state = getState();
        emit({ type: 'lesson', course: state.course, lesson: state.lesson });
        return { ok: true, lesson: state.lesson };
    }

    async function discoverCourses() {
        const ids = accountIds();
        if (!ids.schoolId || !ids.studentId || !ids.token) return { ok: false, reason: 'not-logged-in' };
        const r = await apiGet('/user/yee_my_course_list', {
            schoolId: ids.schoolId,
            studentId: ids.studentId,
            type: 0,
            pageNum: 1,
            pageSize: 100
        });
        if (!r.ok) return { ok: false, reason: r.reason || 'api' };
        const data = r.data;
        let list = [];
        if (Array.isArray(data)) list = data;
        else if (data && Array.isArray(data.list)) list = data.list;
        else if (data && Array.isArray(data.records)) list = data.records;
        else if (data && Array.isArray(data.rows)) list = data.rows;
        return {
            ok: true,
            courses: list.map(function (course) {
                return {
                    id: String(course.id !== undefined ? course.id : course.courseId),
                    title: String(course.courseName || course.name || '未命名课程'),
                    credit: course.credit === undefined ? null : course.credit,
                    cover: course.cover || course.coverUrl || null
                };
            })
        };
    }

    function applyConfig(patch) {
        const applied = [];
        const rejected = [];
        if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
            return { applied: applied, rejected: [{ key: '*', reason: 'bad-patch' }] };
        }
        for (const key of Object.keys(patch)) {
            if (!APPLICABLE.has(key)) { rejected.push({ key: key, reason: 'not-whitelisted' }); continue; }
            const value = patch[key];
            if (key === 'nextDelay') {
                const n = Number(value);
                if (!isFinite(n) || n < 0.5 || n > 10) { rejected.push({ key: key, reason: 'out-of-range' }); continue; }
                CFG[key] = n;
            } else {
                if (typeof value !== 'boolean') { rejected.push({ key: key, reason: 'bad-type' }); continue; }
                CFG[key] = value;
            }
            applied.push(key);
        }
        if (applied.indexOf('mute') >= 0) {
            const v = video();
            if (v) v.muted = !!CFG.mute;
        }
        if (applied.indexOf('autoStart') >= 0 && CFG.autoStart) autoStartedFor = null;
        return { applied: applied, rejected: rejected };
    }

    async function command(name, args) {
        switch (name) {
            case 'play': return ensurePlay();
            case 'pause': {
                const v = video();
                if (!v) return { ok: false, reason: 'no-video' };
                v.pause();
                return { ok: true };
            }
            case 'next': return selectNext({ manual: true });
            case 'refresh':
                meta.catalog = null;
                meta.catalogAt = 0;
                meta.progress = null;
                meta.progressAt = 0;
                refreshMeta(true);
                return { ok: true, state: getState() };
            case 'discoverCourses': return discoverCourses();
            case 'solveCaptcha': return { ok: false, reason: 'unsupported' };
            default: return { ok: false, reason: 'unknown-command' };
        }
    }

    /* ---------------- 自动行为 ---------------- */

    let autoStartedFor = null;
    let nextTimer = null;

    function onEnded(event) {
        if (!CFG.autoNext) return;
        const target = event && event.target;
        if (!target || String(target.tagName || '').toUpperCase() !== 'VIDEO') return;
        if (nextTimer) return;
        const delay = Math.max(0.5, Number(CFG.nextDelay) || 2) * 1000;
        nextTimer = setTimeout(function () {
            nextTimer = null;
            selectNext({ auto: true }).catch(function (e) {
                emit({ type: 'error', code: 'auto-next-failed', message: String((e && e.message) || e), recoverable: true });
            });
        }, delay);
    }

    function onVisibilityChange() {
        if (!CFG.keepPlaying) return;
        let hidden = false;
        try { hidden = document.visibilityState === 'hidden'; } catch (_) { }
        if (!hidden) return;
        const v = video();
        if (v && v.paused && !v.ended) {
            try { v.play().catch(function () { }); } catch (_) { }
        }
    }

    function sample() {
        try {
            refreshMeta(false);
            const state = getState();

            if (!lastState) {
                emit({ type: 'status', loggedIn: state.loggedIn, playing: state.playing, speed: state.speed });
                lastState = state;
            } else {
                if (state.loggedIn !== lastState.loggedIn || state.playing !== lastState.playing || state.speed !== lastState.speed) {
                    emit({ type: 'status', loggedIn: state.loggedIn, playing: state.playing, speed: state.speed });
                }
                const a = lastState.lesson;
                const b = state.lesson;
                if ((a && a.id) !== (b && b.id) || (a && a.title) !== (b && b.title)) {
                    if (b) emit({ type: 'lesson', course: state.course, lesson: b });
                }
                const pa = lastState.progress;
                const pb = state.progress;
                if (pb && pb.totalSec && pb.watchedSec !== null) {
                    const moved = !pa || pa.watchedSec === null || Math.abs(pb.watchedSec - pa.watchedSec) >= 1;
                    if (moved && state.course && state.lesson) {
                        emit({
                            type: 'progress',
                            courseId: state.course.id,
                            lessonId: state.lesson.id,
                            watchedSec: pb.watchedSec,
                            totalSec: pb.totalSec,
                            percent: pb.percent
                        });
                    }
                }
                lastState = state;
            }

            const v = video();
            if (v && CFG.mute && !v.muted) v.muted = true;
            const lesson = currentLesson();
            const key = lesson.id || lesson.title;
            if (CFG.autoStart && v && key && autoStartedFor !== key) {
                if (v.readyState >= 1 || v.currentSrc || v.src) {
                    autoStartedFor = key;
                    ensurePlay().then(function (r) {
                        if (!r.ok) emit({ type: 'error', code: 'autoplay-blocked', message: '自动播放被浏览器拦截', recoverable: true });
                    });
                }
            }
        } catch (e) {
            emit({ type: 'error', code: 'driver-exception', message: String((e && e.message) || e), recoverable: true });
        }
    }

    let lastState = null;

    on(document, 'ended', onEnded);
    on(document, 'visibilitychange', onVisibilityChange);

    const api = {
        apiVersion: API_VERSION,
        id: ID,
        version: VERSION,
        getState: getState,
        applyConfig: applyConfig,
        command: command,
        /** 契约之外的诊断入口，仅供 --debug-plugin 使用。 */
        _debug: function () {
            return {
                engineReady: true,
                hostConnected: !!(W.__cphHost && typeof W.__cphHost.emit === 'function'),
                catalogSize: meta.catalog ? meta.catalog.length : null,
                catalogError: meta.catalogFailAt ? 'failed' : null,
                tokenPresent: !!accountIds().token,
                courseId: meta.courseId
            };
        }
    };

    try {
        Object.defineProperty(W, '__cph', { configurable: false, writable: false, value: Object.freeze(api) });
    } catch (_) {
        W.__cph = Object.freeze(api);
    }

    const timer = setInterval(function () { try { sample(); } catch (_) { } }, POLL_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();

    emit({ type: 'log', level: 'info', message: ID + '@' + VERSION + ' 已注入' });

})(typeof window !== 'undefined' ? window : this);
