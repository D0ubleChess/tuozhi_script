'use strict';
/**
 * 控制台接口（__tzh.applyConfig / __tzh.command）的离线回归。
 *
 * 这两个钩子是「控制台开关能生效」与「下一节能跳」的前提，
 * 而且都在页面上下文里跑，不能靠人工点一遍验证。
 */
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'tuozhi-course-helper.user.js'), 'utf8');

/* vm 里创建的对象来自另一个 realm，原型不同会让 assert.deepEqual 误报。
 * 统一转成普通 JSON 值再比较。 */
const plain = value => JSON.parse(JSON.stringify(value));

function fixture({ active = false } = {}) {
    class Storage {
        constructor() { this.values = new Map(); this.writes = 0; }
        getItem(k) { return this.values.get(k) ?? null; }
        setItem(k, v) { this.writes++; this.values.set(k, String(v)); }
        get length() { return this.values.size; }
        key(i) { return [...this.values.keys()][i] ?? null; }
    }
    class Document extends EventTarget {
        constructor() { super(); this.readyState = 'loading'; this.title = 'fixture'; }
        hasFocus() { return false; }
        get hidden() { return true; }
        get visibilityState() { return 'hidden'; }
        getElementById() { return null; }
        querySelector() { return null; }
        querySelectorAll() { return []; }
    }
    class XHR extends EventTarget { open() { } send() { } }
    const document = new Document();
    const localStorage = new Storage();
    const cfg = { active, ocrKey: 'stub-key', ocrBase: 'https://example.invalid/v1', ocrMode: 'llm' };
    const values = new Map([['tzh_cfg_v1', cfg]]);
    const page = Object.assign(new EventTarget(), {
        Document, Storage, EventTarget, XMLHttpRequest: XHR, FormData,
        document, localStorage,
        navigator: { userAgent: 'fixture', sendBeacon() { return true; } },
        location: { href: 'https://tenant.example.invalid/user/node?nodeId=1', pathname: '/user/node', search: '?nodeId=1' },
        console: { log() { } },
        setTimeout, clearTimeout, setInterval, clearInterval,
        URL, Event, Map, Set, WeakMap
    });
    page.window = page;
    page.unsafeWindow = page;
    page.GM_getValue = (k, d) => values.has(k) ? values.get(k) : d;
    page.GM_setValue = (k, v) => values.set(k, v);
    vm.createContext(page);
    vm.runInContext(source, page, { filename: 'tuozhi-course-helper.user.js' });
    return { page, values };
}

test('两个控制台钩子都存在且可调用', () => {
    const { page } = fixture();
    assert.equal(typeof page.__tzh.applyConfig, 'function');
    assert.equal(typeof page.__tzh.command, 'function');
});

test('applyConfig 拒绝白名单外的键，不静默忽略', () => {
    const { page } = fixture();
    const r = page.__tzh.applyConfig({ evilKey: true, mute: false });
    assert.deepEqual(plain(r.applied), ['mute']);
    assert.deepEqual(plain(r.rejected), [{ key: 'evilKey', reason: 'not-whitelisted' }]);
    assert.equal(page.__tzh.config().mute, false, '白名单内的键必须真的生效');
});

test('applyConfig 做类型校验，不把字符串当布尔', () => {
    const { page } = fixture();
    const r = page.__tzh.applyConfig({ mute: 'false', speed: '2', autoNext: 1 });
    assert.deepEqual(plain(r.applied), ['speed'], '只有合法的 speed 该被接受');
    assert.equal(r.rejected.length, 2);
    assert.ok(r.rejected.every(x => x.reason === 'expected-boolean'));
});

test('applyConfig 给 speed 设合理边界', () => {
    const { page } = fixture();
    assert.equal(page.__tzh.applyConfig({ speed: 0 }).rejected[0].reason, 'out-of-range');
    assert.equal(page.__tzh.applyConfig({ speed: 999 }).rejected[0].reason, 'out-of-range');
    assert.equal(page.__tzh.applyConfig({ speed: 2 }).applied[0], 'speed');
    assert.equal(page.__tzh.config().speed, 2);
});

test('applyConfig 对非对象输入返回结构化错误而不是抛异常', () => {
    const { page } = fixture();
    for (const bad of [null, undefined, 'x', 42, []]) {
        const r = page.__tzh.applyConfig(bad);
        assert.deepEqual(plain(r.applied), []);
        assert.equal(r.rejected.length, 1);
    }
});

test('applyConfig 改动会落盘（否则刷新就丢）', () => {
    const { page, values } = fixture();
    page.__tzh.applyConfig({ autoStart: false, mute: true });
    const stored = values.get('tzh_cfg_v1');
    assert.equal(stored.autoStart, false);
    assert.equal(stored.mute, true);
});

test('applyConfig 不改变总开关', () => {
    const { page } = fixture({ active: false });
    page.__tzh.applyConfig({ mute: false });
    assert.equal(page.__tzh.state().active, false, '改单项开关不能顺手把总开关打开');
});

test('applyConfig 的返回与 diag 都不含凭据', () => {
    const { page } = fixture();
    const r = page.__tzh.applyConfig({ ocrKey: 'new-secret-value' });
    const text = JSON.stringify(r) + JSON.stringify(page.__tzh.config()) + page.__tzh.diag();
    for (const secret of ['stub-key', 'new-secret-value']) assert.equal(text.includes(secret), false, secret);
    assert.equal(page.__tzh.config().ocrKeySet, true);
});

test('command 对未知命令返回 unknown-command', async () => {
    const { page } = fixture();
    assert.deepEqual(plain(await page.__tzh.command('rm -rf /')), { ok: false, reason: 'unknown-command' });
    assert.deepEqual(plain(await page.__tzh.command('')), { ok: false, reason: 'unknown-command' });
});

test('command(next) 在未激活时拒绝，不会偷偷跳页', async () => {
    const { page } = fixture({ active: false });
    const r = await page.__tzh.command('next');
    assert.deepEqual(plain(r), { ok: false, reason: 'inactive' });
});

test('command(solveCaptcha) 在没有验证码时如实报告', async () => {
    const { page } = fixture();
    const r = await page.__tzh.command('solveCaptcha');
    assert.deepEqual(plain(r), { ok: false, reason: 'no-captcha' });
});

test('command(discoverCourses) 没有 courseId 时如实报告，不编造数据', async () => {
    const { page } = fixture();
    const r = await page.__tzh.command('discoverCourses');
    assert.equal(r.ok, false);
    assert.ok(['no-progress', 'no-course'].includes(r.reason), r.reason);
});

test('__tzh 仍然冻结，且没有暴露内部改配置的旁路', () => {
    const { page } = fixture();
    assert(Object.isFrozen(page.__tzh));
    for (const k of ['cfg', 'setActive', 'CFG']) assert.equal(page.__tzh[k], undefined, k);
});
