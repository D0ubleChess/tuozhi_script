'use strict';
/**
 * 海旗课堂驱动的契约与行为回归。
 *
 * 这个平台是独立前端，驱动是手写的；没有引擎的用户脚本测试可以兜底，
 * 所以至少要把 __cph 契约、鉴权头、课程发现、跳过考试/已完成节点这些点锁住。
 */
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const plain = value => JSON.parse(JSON.stringify(value));
const DRIVER = fs.readFileSync(
    path.join(__dirname, '..', 'plugins', 'haiqi-course', 'driver.js'), 'utf8'
);

function section(title, active = false, group = []) {
    const classes = new Set(active ? ['section-item', 'active'] : ['section-item']);
    const el = {
        classList: {
            contains: name => classes.has(name),
            add: name => classes.add(name),
            remove: name => classes.delete(name)
        },
        querySelector: selector => selector === '.section-title' ? { textContent: title } : null,
        click() {
            group.forEach(item => item.classList.remove('active'));
            classes.add('active');
        }
    };
    return el;
}

function response(body, status = 200) {
    return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body
    };
}

function run({ pluginMeta, href = 'https://demo.haiqikeji.com/student/course-study?id=course-1' } = {}) {
    const sections = [];
    sections.push(section('第一节', true, sections));
    sections.push(section('期末考试', false, sections));
    sections.push(section('第二节', false, sections));
    const video = {
        paused: true,
        ended: false,
        readyState: 4,
        currentTime: 12,
        duration: 120,
        playbackRate: 1,
        muted: false,
        currentSrc: 'https://cdn.example.invalid/demo.mp4',
        play() { this.paused = false; return Promise.resolve(); },
        pause() { this.paused = true; }
    };
    const handlers = {};
    const emitted = [];
    const storage = new Map([
        ['userInfo', JSON.stringify({ id: 'student-1', schoolId: 'school-1' })],
        ['student_token', 'demo-token']
    ]);
    const calls = [];

    const sandbox = {
        location: { href, pathname: new URL(href).pathname, search: new URL(href).search },
        localStorage: {
            getItem: key => storage.has(key) ? storage.get(key) : null,
            setItem: (key, value) => storage.set(key, String(value))
        },
        document: {
            querySelector(selector) {
                if (selector === 'video.video-player' || selector === 'video') return video;
                return null;
            },
            querySelectorAll(selector) {
                if (selector === '.course-chapters .section-item') return sections;
                return [];
            },
            addEventListener(type, fn) { handlers[type] = fn; },
            visibilityState: 'visible'
        },
        fetch: async (url, options) => {
            calls.push({ url: String(url), options });
            if (String(url).includes('/user/yee_node_select')) {
                return response({
                    code: 200,
                    data: [
                        {
                            id: 1, name: '第一章', sort: 1, children: [
                                { id: 101, name: '第一节', sort: 1, tabVideo: 1, tabExam: 0, localFile: 'a.mp4' },
                                { id: 102, name: '期末考试', sort: 2, tabVideo: 0, tabExam: 1 }
                            ]
                        },
                        {
                            id: 2, name: '第二章', sort: 2, children: [
                                { id: 103, name: '第二节', sort: 1, tabVideo: 1, tabExam: 0, localFile: 'b.mp4' }
                            ]
                        }
                    ]
                });
            }
            if (String(url).includes('/user/yee_my_course_detail')) {
                return response({ code: 200, data: { course: { id: 999, name: '示例课程' } } });
            }
            if (String(url).includes('/user/get_study_progress')) {
                return response({
                    code: 200,
                    data: {
                        nodeProgressList: [
                            { nodeId: 101, progressPercent: 100, state: 2 },
                            { nodeId: 103, progressPercent: 0, state: 0 }
                        ]
                    }
                });
            }
            if (String(url).includes('/user/yee_my_course_list')) {
                return response({
                    code: 200,
                    data: [{ id: 999, courseName: '示例课程', credit: 2 }]
                });
            }
            return response({ code: 404, msg: 'not found' }, 404);
        },
        console: { error() { }, log() { } },
        setInterval: () => ({ unref() { } }),
        clearInterval() { },
        setTimeout, clearTimeout,
        Date, Object, JSON, Math, String, Number, Array, Set, Promise, Error,
        URL, AbortController, encodeURIComponent, decodeURIComponent, isFinite
    };
    sandbox.window = sandbox;
    if (pluginMeta) sandbox.__cphPlugin = pluginMeta;
    sandbox.__cphHost = {
        emit(payload) { emitted.push(payload); }
    };
    vm.createContext(sandbox);
    vm.runInContext(DRIVER, sandbox);
    return { w: sandbox, sections, video, calls, emitted, handlers };
}

test('__cph 身份与契约完整', () => {
    const { w } = run({ pluginMeta: { id: 'haiqi-course-test', version: '9.9.9' } });
    assert.ok(w.__cph);
    assert.equal(w.__cph.id, 'haiqi-course-test');
    assert.equal(w.__cph.version, '9.9.9');
    for (const key of ['getState', 'applyConfig', 'command']) {
        assert.equal(typeof w.__cph[key], 'function', key);
    }
    assert.equal(w.__cph.apiVersion, 1);
});

test('无 __cphPlugin 时回退到本插件身份', () => {
    const { w } = run();
    assert.equal(w.__cph.id, 'haiqi-course');
});

test('getState 返回完整形状，并读取原生 video 进度', () => {
    const { w } = run();
    const state = plain(w.__cph.getState());
    for (const key of ['loggedIn', 'playing', 'speed', 'course', 'lesson', 'progress', 'captcha', 'stats']) {
        assert.ok(key in state, '缺少字段 ' + key);
    }
    assert.equal(state.course.id, 'course-1');
    assert.equal(state.lesson.title, '第一节');
    assert.equal(state.progress.watchedSec, 12);
    assert.equal(state.progress.totalSec, 120);
    assert.equal(state.progress.percent, 10);
    assert.equal(state.playing, false);
});

test('applyConfig 只接受白名单和正确类型', () => {
    const { w, video } = run();
    const result = plain(w.__cph.applyConfig({
        mute: false,
        speed: 2,
        nextDelay: 99,
        autoStart: 'yes'
    }));
    assert.deepEqual(result.applied, ['mute']);
    assert.equal(result.rejected.find(item => item.key === 'speed').reason, 'not-whitelisted');
    assert.equal(result.rejected.find(item => item.key === 'nextDelay').reason, 'out-of-range');
    assert.equal(result.rejected.find(item => item.key === 'autoStart').reason, 'bad-type');
    assert.equal(video.muted, false);
});

test('discoverCourses 带 Authorization 头并返回课程列表', async () => {
    const { w, calls } = run();
    const result = await w.__cph.command('discoverCourses');
    assert.equal(result.ok, true);
    assert.deepEqual(plain(result.courses), [{ id: '999', title: '示例课程', credit: 2, cover: null }]);
    const call = calls.find(item => item.url.includes('/user/yee_my_course_list'));
    assert.equal(call.options.headers.Authorization, 'demo-token');
    assert.match(call.url, /schoolId=school-1/);
    assert.match(call.url, /studentId=student-1/);
});

test('自动下一节跳过考试节点和已完成节点', async () => {
    const { w, sections, video } = run();
    await w.__cph.command('refresh');
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(w.__cph._debug().catalogSize, 3);

    const result = await w.__cph.command('next');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.lesson.id, '103');
    assert.equal(sections[2].classList.contains('active'), true);
    assert.equal(video.paused, false);
    assert.equal(video.muted, true);
});
